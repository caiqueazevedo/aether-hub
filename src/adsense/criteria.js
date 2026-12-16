import { check, ratioScore, skipped, thresholdScore } from '../core/check.js';
import { scoreCategory } from '../core/scoring.js';
import { words } from './page.js';
import { ADS_COOKIES, ADS_OPT_OUT, AUDIENCE, EDITORIAL_SECTIONS, RESPONSIBLE, TRUST_KINDS } from './rules.js';
import { hamming, minhash, minhashSimilarity, shingles, simhash } from './similarity.js';
import { pathOf, urlKey } from './context.js';

export const CRITERIA = [
  { id: 'value', name: 'Valor único e utilidade real das ferramentas', weight: 25 },
  { id: 'editorial', name: 'Profundidade editorial das páginas principais', weight: 20 },
  { id: 'originality', name: 'Originalidade vs. conteúdo em escala/template', weight: 15 },
  { id: 'trust', name: 'Confiança e identidade', weight: 10 },
  { id: 'architecture', name: 'Arquitetura, navegação e links internos', weight: 10 },
  { id: 'i18n', name: 'Consistência i18n', weight: 5 },
  { id: 'curation', name: 'Curadoria e manutenção contínua', weight: 5 },
  { id: 'demand', name: 'Sinais de procura e indexação', weight: 5 },
  { id: 'technical', name: 'Técnica', weight: 5 }
];

const urlOf = (page) => page.finalUrl || page.url;
const na = (id, title, reason, weight = 1) => check({ id, title, weight, score: null, details: reason, source: 'na' });
const DAY = 86400000;

export function criterionStatus(checks) {
  const scored = checks.filter((item) => item.score !== null);
  const missing = checks.filter((item) => item.source === 'skipped');
  if (!scored.length) return missing.length ? 'not_measured' : 'na';
  return missing.length ? 'partial' : 'measured';
}

export function evaluateCriteria(ctx, extras) {
  const builders = { value: valueChecks, editorial: editorialChecks, originality: originalityChecks, trust: trustChecks, architecture: architectureChecks, i18n: i18nChecks, curation: curationChecks, demand: demandChecks, technical: technicalChecks };
  return CRITERIA.map((criterion) => {
    const checks = builders[criterion.id](ctx, extras);
    const score = scoreCategory(checks);
    const status = criterionStatus(checks);
    const lost = score === null ? null : Math.round(((100 - score) / 100) * criterion.weight * 10) / 10;
    return { ...criterion, score, status, lost, checks };
  });
}

function valueChecks(ctx, { smoke }) {
  const pages = ctx.mainPages;
  if (!pages.length) return [skipped('value-pages', 'Páginas principais encontradas', 'Nenhuma ferramenta ou página principal encontrada no inventário.', 1)];
  const unclear = pages.filter((page) => !(page.data.h1[0] && (page.data.description || '').length >= 50 && AUDIENCE.test(page.data.mainText)));
  const thin = pages.filter((page) => page.kind === 'tool' && !(page.data.controls > 0 && page.usefulTokens.length >= 120));
  const checks = [
    check({ id: 'value-task-audience', title: 'Tarefa e público claros em cada página principal', weight: 3, score: ratioScore(unclear.length, pages.length), impact: 'high', effort: 'medium', pages: unclear.map(urlOf), details: `${pages.length - unclear.length} de ${pages.length} páginas têm H1, descrição de pelo menos 50 caracteres e dizem para quem são.`, recommendation: 'Diga no H1 e na descrição a tarefa que a ferramenta resolve e, no texto, para quem ela é (ex.: "para freelancers que mandam propostas").' }),
    check({ id: 'value-own-substance', title: 'Ferramenta com interação e conteúdo próprio', weight: 3, score: ctx.tools.length ? ratioScore(thin.length, ctx.tools.length) : null, impact: 'high', effort: 'medium', pages: thin.map(urlOf), details: ctx.tools.length ? `${ctx.tools.length - thin.length} de ${ctx.tools.length} ferramentas têm campos para usar e pelo menos 120 palavras próprias, fora do texto repetido em todo o site.` : 'Nenhuma página reconhecida como ferramenta (campos de formulário ou upload). Configure adsense.tools se o site tiver ferramentas.', recommendation: 'Mostre o que só esta ferramenta entrega: um resultado de exemplo, o formato do arquivo gerado, o que ela faz que uma busca genérica não faz.', source: ctx.tools.length ? 'heuristic' : 'na' })
  ];
  if (ctx.settings.phase < 3) checks.push(skipped('value-smoke', 'Resultado real no smoke test', `Fase ${ctx.settings.phase}: o smoke test só entra na Fase 3. Parte do critério não medida e nota provisória.`, 4));
  else if (!smoke.ran) checks.push(skipped('value-smoke', 'Resultado real no smoke test', smoke.reason, 4));
  else {
    const failed = smoke.results.filter((item) => !item.ok);
    checks.push(check({ id: 'value-smoke', title: 'Resultado real no smoke test', weight: 4, score: ratioScore(failed.length, smoke.results.length), impact: 'critical', effort: 'medium', pages: failed.map((item) => item.url), items: smoke.results.map((item) => `${item.ok ? 'OK' : 'Falhou'}: ${item.name}${item.ok ? '' : ` (${item.reason})`}`), source: 'smoke', recommendation: 'Corrija as ferramentas que não geraram o resultado com o arquivo de teste.' }));
  }
  return checks;
}

export function editorialSections(page) {
  const headings = page.data.headings.map((heading) => heading.text).join(' \n ');
  const found = new Set(EDITORIAL_SECTIONS.filter((section) => section.pattern.test(headings)).map((section) => section.id));
  if (page.data.orderedSteps >= 3) found.add('steps');
  if (page.data.detailsCount >= 2 || page.data.ldTypes.includes('FAQPage') || linksOwnFaq(page)) found.add('faq');
  if (page.data.ldTypes.includes('HowTo')) found.add('steps');
  return found;
}

const FAQ_PATTERN = EDITORIAL_SECTIONS.find((section) => section.id === 'faq').pattern;

function linksOwnFaq(page) {
  const url = page.finalUrl || page.url;
  const base = url.endsWith('/') ? url : `${url}/`;
  return (page.data.links ?? []).some((link) => {
    if (link.inChrome || !link.href.startsWith(base) || link.href === base) return false;
    const rest = link.href.slice(base.length).split(/[?#]/)[0];
    return FAQ_PATTERN.test(link.text) || /^(perguntas-frequentes|faq|duvidas)\/?$/i.test(rest);
  });
}

function editorialChecks(ctx) {
  const pages = ctx.mainPages;
  if (!pages.length) return [skipped('editorial-pages', 'Páginas principais encontradas', 'Nenhuma página principal no inventário.')];
  const sectionScores = pages.map((page) => {
    const found = editorialSections(page);
    return { page, found, missing: EDITORIAL_SECTIONS.filter((section) => !found.has(section.id)).map((section) => section.name) };
  });
  const sectionScore = sectionScores.reduce((sum, item) => sum + item.found.size / EDITORIAL_SECTIONS.length, 0) / pages.length;
  const wordScores = pages.map((page) => ({ page, count: page.usefulTokens.length, score: thresholdScore(page.usefulTokens.length, 600, 150) }));
  const interfaceOnly = wordScores.filter((item) => item.count < 150);
  return [
    check({ id: 'editorial-sections', title: 'Modelo completo: para que serve, casos de uso, passo a passo, exemplo, limites e FAQ', weight: 3, score: sectionScore, impact: 'high', effort: 'high', pages: sectionScores.filter((item) => item.missing.length).map((item) => urlOf(item.page)), items: sectionScores.filter((item) => item.missing.length).slice(0, 50).map((item) => `${urlOf(item.page)}: falta ${item.missing.join(', ')}`), details: `Em média ${Math.round(sectionScore * EDITORIAL_SECTIONS.length * 10) / 10} das ${EDITORIAL_SECTIONS.length} seções por página (pelos títulos, listas numeradas e blocos de FAQ).`, recommendation: 'Dê a cada página principal as seis seções com títulos próprios. O exemplo real e os limites são as que mais separam uma página útil de uma página feita em série.' }),
    check({ id: 'editorial-words', title: 'Palavras úteis fora do texto repetido do site', weight: 2, score: wordScores.reduce((sum, item) => sum + item.score, 0) / pages.length, impact: 'high', effort: 'high', pages: interfaceOnly.map((item) => urlOf(item.page)), items: wordScores.sort((a, b) => a.count - b.count).slice(0, 30).map((item) => `${urlOf(item.page)}: ${item.count} palavras próprias`), details: `${interfaceOnly.length} de ${pages.length} páginas têm menos de 150 palavras próprias (só interface). A meta é 600.`, recommendation: 'Escreva texto próprio em cada página, sem contar menu, rodapé e blocos que se repetem no site todo.' })
  ];
}

function originalityChecks(ctx) {
  const pages = ctx.active.filter((page) => page.kind !== 'trust' && page.usefulTokens.length >= 30);
  if (pages.length < 2) return [na('originality-pairs', 'Páginas para comparar', 'Menos de duas páginas com texto próprio para comparar.')];
  const signatures = pages.map((page) => ({ page, text: minhash(shingles(page.usefulTokens, 5)), layout: simhash(shingles(page.data.tagSequence, 4)) }));
  const nearest = new Map(signatures.map((item) => [item, { similarity: 0, other: null, sameLayout: false }]));
  for (let a = 0; a < signatures.length; a += 1) {
    for (let b = a + 1; b < signatures.length; b += 1) {
      const similarity = minhashSimilarity(signatures[a].text, signatures[b].text);
      const sameLayout = hamming(signatures[a].layout, signatures[b].layout) <= 8;
      for (const [self, other] of [[signatures[a], signatures[b]], [signatures[b], signatures[a]]]) {
        const best = nearest.get(self);
        if (similarity > best.similarity) nearest.set(self, { similarity, other: other.page, sameLayout });
      }
    }
  }
  const entries = [...nearest].map(([item, best]) => ({ page: item.page, ...best }));
  const duplicates = entries.filter((item) => item.similarity >= 0.5);
  const swapped = entries.filter((item) => item.sameLayout && item.similarity >= 0.3);
  const layoutGroups = new Map();
  for (const item of signatures) {
    const key = signatures.find((other) => hamming(other.layout, item.layout) <= 8);
    layoutGroups.set(key, (layoutGroups.get(key) ?? 0) + 1);
  }
  const biggest = Math.max(...layoutGroups.values());
  const describe = (item) => `${urlOf(item.page)} ≈ ${urlOf(item.other)} (${Math.round(item.similarity * 100)}% do texto em comum)`;
  return [
    check({ id: 'originality-name-swap', title: 'Páginas do mesmo molde com texto próprio, não só o nome trocado', weight: 3, score: ratioScore(swapped.length, pages.length), impact: 'high', effort: 'high', pages: swapped.map((item) => urlOf(item.page)), items: swapped.sort((a, b) => b.similarity - a.similarity).slice(0, 40).map(describe), details: `${swapped.length} de ${pages.length} páginas repetem 30% ou mais do texto de outra página com a mesma estrutura. O maior molde tem ${biggest} páginas (incluindo arena e EN, se estiverem no inventário).`, recommendation: 'Reescreva o texto das páginas listadas com exemplos, casos e limites próprios. Trocar só o nome da ferramenta num texto padrão é o sinal de conteúdo em escala que o AdSense reprova.' }),
    check({ id: 'originality-near-duplicates', title: 'Sem páginas quase iguais no site', weight: 2, score: ratioScore(duplicates.length, pages.length), impact: 'high', effort: 'medium', pages: duplicates.map((item) => urlOf(item.page)), items: duplicates.sort((a, b) => b.similarity - a.similarity).slice(0, 40).map(describe), details: `${duplicates.length} de ${pages.length} páginas têm metade ou mais do texto igual ao de outra página.`, recommendation: 'Junte as páginas quase iguais numa só, com redirect 301, ou diferencie o conteúdo de verdade.' })
  ];
}

function trustChecks(ctx, { vetoes }) {
  const about = ctx.trust.about;
  const responsible = about.find((page) => RESPONSIBLE.test(page.data.mainText) || page.data.persons.length);
  const contact = ctx.trust.contact;
  const emailVisible = ctx.html.some((page) => page.data.links.some((link) => /^mailto:/i.test(link.href)) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(page.data.text));
  const privacyOk = vetoes.find((veto) => veto.id === 'privacy-ads-cookies')?.status === 'pass';
  const privacyPages = ctx.trust.privacy.filter((page) => ADS_COOKIES.some((pattern) => pattern.test(page.data.text)));
  const existing = Object.keys(TRUST_KINDS).filter((kind) => ctx.trust[kind].length);
  const pages = ctx.active.filter((page) => page.kind !== 'trust');
  const reach = pages.map((page) => {
    const linked = existing.filter((kind) => page.data.links.some((link) => ctx.trustLinkTargets[kind].has(urlKey(link.href))));
    return { page, missing: existing.filter((kind) => !linked.includes(kind)) };
  });
  const reachScore = existing.length && pages.length ? reach.reduce((sum, item) => sum + (existing.length - item.missing.length) / existing.length, 0) / pages.length : null;
  return [
    check({ id: 'trust-about', title: 'Página Sobre com responsável real', weight: 3, score: responsible ? 1 : about.length ? 0.4 : 0, impact: 'high', effort: 'low', pages: about.map(urlOf), details: responsible ? `${urlOf(responsible)} diz quem está por trás do site.` : about.length ? 'A página Sobre existe, mas não diz quem é o responsável.' : 'Nenhuma página Sobre encontrada.', recommendation: 'Tenha uma página Sobre com o nome de quem mantém o site, a experiência dessa pessoa e por que as ferramentas existem.' }),
    check({ id: 'trust-contact', title: 'Contato visível', weight: 2, score: contact.length ? 1 : emailVisible ? 0.6 : 0, impact: 'medium', effort: 'low', pages: contact.map(urlOf), details: contact.length ? `Página de contato: ${urlOf(contact[0])}.` : emailVisible ? 'Há um e-mail no site, mas não uma página de contato.' : 'Nenhuma página de contato nem e-mail encontrado.', recommendation: 'Crie uma página de Contato com e-mail ou formulário, linkada no rodapé.' }),
    privacyOk
      ? check({ id: 'trust-privacy-optout', title: 'Privacidade explica como desativar anúncios personalizados', weight: 2, score: privacyPages.some((page) => ADS_OPT_OUT.test(page.data.text) || page.data.links.some((link) => ADS_OPT_OUT.test(link.href))) ? 1 : 0.5, impact: 'medium', effort: 'low', pages: privacyPages.map(urlOf), recommendation: 'Inclua o link para as Configurações de anúncios do Google (adssettings.google.com) e, se quiser, para aboutads.info.' })
      : na('trust-privacy-optout', 'Privacidade explica como desativar anúncios personalizados', 'A política de privacidade já reprova no veto, então este item não desconta de novo.', 2),
    check({ id: 'trust-terms', title: 'Termos de uso', weight: 1, score: ctx.trust.terms.length ? 1 : 0, impact: 'medium', effort: 'low', pages: ctx.trust.terms.map(urlOf), recommendation: 'Publique os Termos de uso e linke no rodapé.' }),
    reachScore === null
      ? na('trust-reachable', 'Páginas de confiança acessíveis de qualquer página', 'Nenhuma página de confiança encontrada para checar os links.', 2)
      : check({ id: 'trust-reachable', title: 'Páginas de confiança acessíveis de qualquer página', weight: 2, score: reachScore, impact: 'medium', effort: 'low', pages: reach.filter((item) => item.missing.length).map((item) => urlOf(item.page)), items: reach.filter((item) => item.missing.length).slice(0, 30).map((item) => `${urlOf(item.page)}: sem link para ${item.missing.map((kind) => TRUST_KINDS[kind].name).join(', ')}`), details: `Checado em ${pages.length} páginas para ${existing.map((kind) => TRUST_KINDS[kind].name).join(', ')}.`, recommendation: 'Coloque Sobre, Contato, Privacidade e Termos no rodapé comum a todas as páginas, inclusive as do arena e as em inglês.' })
  ];
}

function architectureChecks(ctx) {
  const inventory = ctx.inventory;
  const checks = [];
  const sitemaps = inventory.sitemaps;
  const badSitemaps = sitemaps.filter((item) => !item.valid);
  const robotsOnly = sitemaps.filter((item) => item.declaredInRobots && !item.index && !item.inIndex && sitemaps.some((other) => other.index));
  checks.push(check({ id: 'architecture-sitemaps', title: 'Todos os sitemaps do robots.txt respondem e são válidos', weight: 2, score: sitemaps.length ? ratioScore(badSitemaps.length, sitemaps.length) : 0, impact: 'high', effort: 'low', items: [...badSitemaps.map((item) => `${item.url} → ${item.status}`), ...robotsOnly.map((item) => `Só no robots.txt, fora do índice: ${item.url} (${item.entries} URLs)`)], details: `${sitemaps.length} sitemap(s) lidos, ${inventory.sitemapUrls.length} URLs no total, ${inventory.pages.length} URLs no inventário${inventory.truncated ? ` (cortado em ${ctx.settings.maxPages})` : ''}.`, recommendation: 'Mantenha todos os sitemaps válidos e listados no índice de sitemaps, além do robots.txt.' }));

  const indexable = ctx.active.filter((page) => !/noindex/i.test(`${page.data.robots || ''} ${page.xRobots || ''}`));
  const sitemapKeys = new Set(inventory.sitemapUrls.map(urlKey));
  const orphans = indexable.filter((page) => sitemapKeys.has(urlKey(page.url)) && page.kind !== 'home' && !(ctx.inbound.get(urlKey(urlOf(page)))?.size));
  checks.push(check({ id: 'architecture-orphans', title: 'Sem páginas órfãs (no sitemap, mas sem links internos)', weight: 3, score: ratioScore(orphans.length, indexable.length), impact: 'high', effort: 'medium', pages: orphans.map(urlOf), details: `${orphans.length} de ${indexable.length} páginas indexáveis não recebem nenhum link de outra página do site.`, recommendation: 'Linke cada página a partir de um hub, de uma categoria ou dos guias relacionados. Página que só existe no sitemap parece feita para robô.' }));

  if (ctx.guides.length && ctx.tools.length) {
    const toolKeys = new Set(ctx.tools.map((page) => urlKey(urlOf(page))));
    const guideKeys = new Set(ctx.guides.map((page) => urlKey(urlOf(page))));
    const guidesWithout = ctx.guides.filter((page) => !page.data.links.some((link) => toolKeys.has(urlKey(link.href))));
    const toolsWithout = ctx.tools.filter((page) => !page.data.links.some((link) => guideKeys.has(urlKey(link.href))));
    checks.push(check({ id: 'architecture-guide-tool', title: 'Guias e ferramentas se linkam nos dois sentidos', weight: 3, score: (ratioScore(guidesWithout.length, ctx.guides.length) + ratioScore(toolsWithout.length, ctx.tools.length)) / 2, impact: 'medium', effort: 'low', pages: [...guidesWithout, ...toolsWithout].map(urlOf), details: `${guidesWithout.length} de ${ctx.guides.length} guias sem link para ferramenta e ${toolsWithout.length} de ${ctx.tools.length} ferramentas sem link para guia.`, recommendation: 'Em cada guia, link para a ferramenta que ele ensina a usar. Em cada ferramenta, link para o guia correspondente.' }));
  } else {
    checks.push(na('architecture-guide-tool', 'Guias e ferramentas se linkam nos dois sentidos', ctx.guides.length ? 'Nenhuma ferramenta reconhecida.' : 'Nenhum guia encontrado.', 3));
  }

  const home = ctx.html.find((page) => page.kind === 'home' && pathOf(urlOf(page)) === '/') || ctx.html.find((page) => page.kind === 'home');
  if (home) {
    const depth = new Map([[urlKey(urlOf(home)), 0]]);
    const queue = [home];
    while (queue.length) {
      const page = queue.shift();
      const level = depth.get(urlKey(urlOf(page)));
      for (const link of page.data.links) {
        const key = urlKey(link.href);
        if (depth.has(key)) continue;
        const target = ctx.byKey.get(key);
        if (!target?.data) continue;
        depth.set(key, level + 1);
        depth.set(urlKey(urlOf(target)), level + 1);
        queue.push(target);
      }
    }
    const deep = indexable.filter((page) => (depth.get(urlKey(urlOf(page))) ?? Infinity) > 3);
    checks.push(check({ id: 'architecture-depth', title: 'Hierarquia clara: páginas a até 3 cliques da home', weight: 2, score: ratioScore(deep.length, indexable.length), impact: 'medium', effort: 'medium', pages: deep.map(urlOf), details: `${deep.length} de ${indexable.length} páginas ficam a mais de 3 cliques da home ou não são alcançáveis por links.`, recommendation: 'Crie páginas de categoria ou um hub que leve a todas as ferramentas e guias em poucos cliques.' }));
  }

  const brokenInSitemap = inventory.pages.filter((page) => page.inSitemap && (page.status >= 400 || page.error || page.redirected));
  checks.push(check({ id: 'architecture-sitemap-errors', title: 'Sitemap sem URLs com erro ou redirect', weight: 2, score: ratioScore(brokenInSitemap.length, inventory.sitemapUrls.length || 1), impact: 'medium', effort: 'low', pages: brokenInSitemap.map((page) => page.url), items: brokenInSitemap.slice(0, 30).map((page) => `${page.url} → ${page.error || page.status}${page.redirected ? ` (vai para ${page.finalUrl})` : ''}`), recommendation: 'Deixe no sitemap só URLs finais que respondem 200.' }));
  return checks;
}

function i18nChecks(ctx) {
  const pages = ctx.active;
  const multilingual = pages.some((page) => page.data.hreflang.length) || pages.some((page) => /^\/en(?:\/|$)/i.test(pathOf(urlOf(page)))) || new Set(pages.map((page) => (page.data.lang || '').slice(0, 2)).filter(Boolean)).size > 1;
  const checks = [];
  const noCanonical = pages.filter((page) => !page.data.canonical);
  const foreignCanonical = pages.filter((page) => page.data.canonical && urlKey(page.data.canonical) !== urlKey(urlOf(page)) && !ctx.byKey.get(urlKey(page.data.canonical))?.data);
  checks.push(check({ id: 'i18n-canonical', title: 'Canonical presente e apontando para página que existe', weight: 2, score: ratioScore(noCanonical.length + foreignCanonical.length, pages.length), impact: 'medium', effort: 'low', pages: [...noCanonical, ...foreignCanonical].map(urlOf), items: foreignCanonical.slice(0, 20).map((page) => `${urlOf(page)} → canonical ${page.data.canonical} (não encontrado no inventário)`), details: `${noCanonical.length} sem canonical e ${foreignCanonical.length} com canonical para URL que não está no inventário.`, recommendation: 'Cada página deve ter canonical para a própria URL final.' }));
  if (!multilingual) {
    checks.push(na('i18n-hreflang', 'hreflang recíproco', 'O site tem um idioma só.', 2));
    checks.push(na('i18n-en-real', 'Links /en levam a conteúdo em inglês', 'O site tem um idioma só.', 2));
  } else {
    const withAlternates = pages.filter((page) => page.data.hreflang.length);
    const broken = [];
    for (const page of withAlternates) {
      for (const alternate of page.data.hreflang) {
        if (urlKey(alternate.href) === urlKey(urlOf(page))) continue;
        const target = ctx.byKey.get(urlKey(alternate.href));
        if (!target?.data) broken.push(`${urlOf(page)} → ${alternate.lang}: ${alternate.href} não encontrado`);
        else if (!target.data.hreflang.some((back) => urlKey(back.href) === urlKey(urlOf(page)))) broken.push(`${urlOf(page)} → ${alternate.lang}: ${urlOf(target)} não aponta de volta`);
      }
    }
    const pagesWithBroken = new Set(broken.map((item) => item.split(' → ')[0]));
    checks.push(withAlternates.length
      ? check({ id: 'i18n-hreflang', title: 'hreflang recíproco', weight: 2, score: ratioScore(pagesWithBroken.size, withAlternates.length), impact: 'medium', effort: 'low', pages: [...pagesWithBroken], items: broken.slice(0, 40), details: `${pagesWithBroken.size} de ${withAlternates.length} páginas com hreflang sem retorno ou com alvo inexistente.`, recommendation: 'Cada versão deve listar todas as outras, e cada uma delas deve apontar de volta.' })
      : check({ id: 'i18n-hreflang', title: 'hreflang recíproco', weight: 2, score: 0, impact: 'medium', effort: 'low', details: 'O site tem mais de um idioma, mas nenhuma página declara hreflang.', recommendation: 'Declare hreflang entre as versões de cada página.' }));
    const enTargets = new Map();
    for (const page of ctx.html) for (const link of page.data.links) if (/^\/en(?:\/|$)/i.test(pathOf(link.href)) && urlKey(link.href).startsWith(urlKey(ctx.inventory.origin))) enTargets.set(urlKey(link.href), urlOf(page));
    for (const page of pages) if (/^\/en(?:\/|$)/i.test(pathOf(page.url))) enTargets.set(urlKey(page.url), urlKey(page.url));
    const notEnglish = [...enTargets].filter(([key]) => {
      const target = ctx.byKey.get(key);
      return !target?.data || !(target.data.lang || '').startsWith('en') || !/^\/en(?:\/|$)/i.test(pathOf(urlOf(target)));
    });
    checks.push(check({ id: 'i18n-en-real', title: 'Links /en levam a conteúdo em inglês de verdade', weight: 2, score: enTargets.size ? ratioScore(notEnglish.length, enTargets.size) : null, impact: 'medium', effort: 'low', pages: notEnglish.map(([key]) => key), items: notEnglish.slice(0, 30).map(([key, from]) => { const target = ctx.byKey.get(key); return `${key} (linkado em ${from}): ${!target?.data ? `responde ${target?.status ?? 'sem resposta'}` : `lang=${target.data.lang || 'ausente'}${target.redirected ? `, redireciona para ${urlOf(target)}` : ''}`}`; }), details: `${notEnglish.length} de ${enTargets.size} URLs /en não são páginas com lang=en.`, recommendation: 'Só linke /en para páginas que existem em inglês e têm <html lang="en">. Não redirecione /en para a versão em português.', source: enTargets.size ? 'heuristic' : 'na' }));
  }
  const catalog = ctx.settings.catalogUrls;
  const sitemapKeys = new Set(ctx.inventory.sitemapUrls.map(urlKey));
  if (catalog?.length) {
    const catalogKeys = catalog.map((url) => urlKey(new URL(url, ctx.inventory.origin).href));
    const missing = catalogKeys.filter((key) => !sitemapKeys.has(key));
    const extra = [...sitemapKeys].filter((key) => !catalogKeys.includes(key));
    checks.push(check({ id: 'i18n-sitemap-catalog', title: 'Sitemap coerente com o catálogo', weight: 1, score: ratioScore(missing.length + extra.length, catalogKeys.length + extra.length), impact: 'low', effort: 'low', items: [...missing.map((key) => `No catálogo, fora do sitemap: ${key}`), ...extra.slice(0, 30).map((key) => `No sitemap, fora do catálogo: ${key}`)], recommendation: 'Gere o sitemap a partir do mesmo catálogo que gera as páginas.' }));
  } else {
    const linkedOnly = ctx.active.filter((page) => !page.inSitemap && !page.redirected && page.kind !== 'trust' && !/noindex/i.test(`${page.data.robots || ''} ${page.xRobots || ''}`));
    checks.push(check({ id: 'i18n-sitemap-catalog', title: 'Sitemap coerente com as páginas publicadas', weight: 1, score: ratioScore(linkedOnly.length, ctx.active.length), impact: 'low', effort: 'low', pages: linkedOnly.map(urlOf), details: `${linkedOnly.length} páginas indexáveis encontradas por links ficaram fora de todos os sitemaps. Para comparar com o catálogo real, configure adsense.catalog.`, recommendation: 'Inclua no sitemap todas as páginas publicadas e indexáveis.' }));
  }
  return checks;
}

function parseDate(value) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time);
}

function curationChecks(ctx) {
  const pages = (ctx.guides.length ? ctx.guides : ctx.mainPages).filter(Boolean);
  if (!pages.length) return [na('curation-dates', 'Datas de publicação', 'Nenhum guia ou página principal para avaliar.')];
  const lastmods = ctx.inventory.lastmods || {};
  const dated = pages.map((page) => ({ page, published: parseDate(page.data.dates.published), modified: parseDate(page.data.dates.modified) || parseDate(lastmods[page.url]) }));
  const withDate = dated.filter((item) => item.published);
  const checks = [check({ id: 'curation-dates', title: 'Datas de publicação visíveis', weight: 1, score: withDate.length / pages.length, impact: 'low', effort: 'low', pages: dated.filter((item) => !item.published).map((item) => urlOf(item.page)), details: `${withDate.length} de ${pages.length} ${ctx.guides.length ? 'guias' : 'páginas'} com data de publicação (JSON-LD, meta article ou <time>).`, recommendation: 'Mostre a data de publicação e a de atualização e declare datePublished/dateModified no JSON-LD.' })];
  if (withDate.length >= 5) {
    const byDay = new Map();
    for (const item of withDate) {
      const day = item.published.toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
    }
    const [topDay, topCount] = [...byDay].sort((a, b) => b[1] - a[1])[0];
    const share = topCount / withDate.length;
    checks.push(check({ id: 'curation-batch', title: 'Publicação distribuída, não em lote', weight: 2, score: thresholdScore(share, 0.3, 0.8), impact: 'medium', effort: 'high', details: `${topCount} de ${withDate.length} (${Math.round(share * 100)}%) publicados no mesmo dia (${topDay}).`, recommendation: 'Publique e revise os guias aos poucos. Muitos guias com a mesma data parecem gerados em lote.' }));
  } else checks.push(na('curation-batch', 'Publicação distribuída, não em lote', 'Menos de 5 páginas com data para avaliar lote.', 2));
  const events = dated.flatMap((item) => [item.published, item.modified].filter(Boolean));
  const since = ctx.now.getTime() - 8 * 7 * DAY;
  const activeWeeks = new Set(events.filter((date) => date.getTime() >= since && date.getTime() <= ctx.now.getTime()).map((date) => Math.floor((ctx.now.getTime() - date.getTime()) / (7 * DAY))));
  checks.push(events.length
    ? check({ id: 'curation-cadence', title: 'Cadência nas últimas 8 semanas', weight: 1, score: thresholdScore(activeWeeks.size, 4, 0), impact: 'low', effort: 'medium', details: `${activeWeeks.size} das últimas 8 semanas com publicação ou atualização (datas das páginas e lastmod do sitemap).`, recommendation: 'Mantenha um ritmo de publicação e revisão, mesmo pequeno, toda semana ou a cada quinze dias.' })
    : na('curation-cadence', 'Cadência nas últimas 8 semanas', 'Nenhuma data nas páginas nem lastmod no sitemap.', 1));
  const updated = withDate.filter((item) => item.modified && item.modified.getTime() - item.published.getTime() > 7 * DAY);
  checks.push(withDate.length
    ? check({ id: 'curation-updates', title: 'Atualizações depois da publicação', weight: 1, score: thresholdScore(updated.length / withDate.length, 0.2, 0), impact: 'low', effort: 'medium', details: `${updated.length} de ${withDate.length} atualizados mais de 7 dias depois de publicados. O auditor vê a data, não se a mudança foi substancial.`, recommendation: 'Revise os guias com conteúdo novo (exemplos, prints, perguntas que chegaram) e atualize a dateModified só quando houver mudança real.' })
    : na('curation-updates', 'Atualizações depois da publicação', 'Sem datas de publicação.', 1));
  return checks;
}

function demandChecks(ctx, { searchConsole }) {
  if (!searchConsole) return [skipped('demand-search-console', 'Search Console (28 dias)', 'Não medido: nenhum dado do Search Console. Configure a conta de serviço (adsense.searchConsoleServiceAccount) ou exporte o relatório e use --search-console. O peso deste critério vai para os outros e a nota fica provisória, com teto de 84.', 1)];
  const indexable = ctx.active.filter((page) => !/noindex/i.test(`${page.data.robots || ''} ${page.xRobots || ''}`)).length || 1;
  const checks = [];
  checks.push(searchConsole.indexedPages === null
    ? skipped('demand-indexed', 'Páginas indexadas', 'O arquivo do Search Console não traz o número de páginas indexadas.', 2)
    : check({ id: 'demand-indexed', title: 'Páginas indexadas', weight: 2, score: thresholdScore(searchConsole.indexedPages / indexable, 0.8, 0.1), impact: 'high', effort: 'high', details: `${searchConsole.indexedPages} páginas indexadas de ${indexable} indexáveis no inventário.`, recommendation: 'Veja no relatório de Páginas do Search Console por que as outras não foram indexadas.', source: 'search-console' }));
  checks.push(searchConsole.impressions === null
    ? skipped('demand-impressions', 'Impressões em 28 dias', 'O arquivo não traz impressões.', 1)
    : check({ id: 'demand-impressions', title: 'Impressões em 28 dias', weight: 1, score: Math.min(1, Math.log10(searchConsole.impressions + 1) / 4), impact: 'medium', effort: 'high', details: `${searchConsole.impressions} impressões${searchConsole.days ? ` em ${searchConsole.days} dias` : ''}. A meta é 10 mil.`, source: 'search-console' }));
  checks.push(searchConsole.clicks === null
    ? skipped('demand-clicks', 'Cliques em 28 dias', 'O arquivo não traz cliques.', 1)
    : check({ id: 'demand-clicks', title: 'Cliques em 28 dias', weight: 1, score: Math.min(1, Math.log10(searchConsole.clicks + 1) / 3), impact: 'medium', effort: 'high', details: `${searchConsole.clicks} cliques${searchConsole.days ? ` em ${searchConsole.days} dias` : ''}. A meta é mil.`, source: 'search-console' }));
  return checks;
}

const TECH_CATEGORIES = [['technical', 'Técnico (crawl)', 2], ['mobile', 'Mobile', 1], ['performance', 'Velocidade', 1], ['accessibility', 'Acessibilidade', 1]];

function technicalChecks(ctx) {
  return TECH_CATEGORIES.map(([id, name, weight]) => {
    const category = ctx.categories.find((item) => item.id === id);
    if (!category || category.score === null || category.score === undefined) return skipped(`technical-${id}`, `Categoria ${name}`, 'Categoria não avaliada nesta auditoria.', weight);
    return check({ id: `technical-${id}`, title: `Categoria ${name}`, weight, score: category.score / 100, impact: 'medium', effort: 'medium', details: `Nota ${category.score} na categoria ${category.name || name} do auditor.`, recommendation: `Veja as melhorias da categoria ${category.name || name} no relatório principal.`, source: 'auditor' });
  });
}

