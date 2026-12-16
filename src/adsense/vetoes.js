import { hash32 } from './similarity.js';
import { ADS_COOKIES, POLICY_LISTS } from './rules.js';
import { urlKey } from './context.js';

const PUB_ID = /^ca-pub-\d{10,20}$/i;

export function expectedPublisher(ctx) {
  if (ctx.settings.publisherId) return ctx.settings.publisherId.replace(/^pub-/i, 'ca-pub-').toLowerCase();
  const counts = new Map();
  for (const page of ctx.html) for (const marker of page.data.adsense.markers) if (marker.value && PUB_ID.test(marker.value)) counts.set(marker.value.toLowerCase(), (counts.get(marker.value.toLowerCase()) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function ownershipVeto(ctx) {
  const publisher = expectedPublisher(ctx);
  const pages = ctx.html.filter((page) => !page.excluded);
  const missing = [];
  const mismatched = [];
  for (const page of pages) {
    const values = page.data.adsense.markers.map((marker) => (marker.value || '').toLowerCase()).filter(Boolean);
    if (!values.length) missing.push(page.finalUrl || page.url);
    else if (publisher && !values.includes(publisher)) mismatched.push(`${page.finalUrl || page.url} (${values.join(', ')})`);
  }
  const ok = Boolean(publisher) && !missing.length && !mismatched.length;
  return {
    id: 'ownership',
    title: 'Propriedade do site verificável em todo o inventário',
    status: ok ? 'pass' : 'fail',
    source: 'auditor',
    details: !publisher
      ? 'Nenhuma página tem a meta google-adsense-account nem o código do AdSense com um ca-pub.'
      : ok
        ? `As ${pages.length} páginas do inventário têm a verificação de ${publisher}.`
        : `${missing.length} de ${pages.length} páginas sem meta ou código de verificação${mismatched.length ? ` e ${mismatched.length} com outro ca-pub` : ''}.`,
    recommendation: 'Coloque <meta name="google-adsense-account" content="ca-pub-…"> (ou o código do AdSense) no <head> de todas as páginas, inclusive as de cada ferramenta, do arena e as em inglês. Confirme também no painel do AdSense que o site aparece como verificado: isso o auditor não vê.',
    evidence: [...missing.map((url) => `Sem verificação: ${url}`), ...mismatched.map((item) => `Outro ca-pub: ${item}`)],
    publisher
  };
}

const strongFields = (page) => [
  ['URL', decodeURIComponent(page.finalUrl || page.url).replace(/[-_/]+/g, ' ')],
  ['título', page.data.title],
  ['H1', page.data.h1.join(' | ')],
  ['descrição', page.data.description || '']
];

export function policyScan(ctx) {
  const extra = (ctx.settings.policy?.extra ?? []).map((item) => ({ severity: 'veto', ...item, pattern: new RegExp(item.pattern, 'i') }));
  const lists = [...POLICY_LISTS, ...extra];
  const ignore = (ctx.settings.policy?.ignore ?? []).map((pattern) => new RegExp(pattern, 'i'));
  const evidence = [];
  const review = [];
  for (const page of ctx.html) {
    const url = page.finalUrl || page.url;
    if (page.kind === 'trust' || ignore.some((pattern) => pattern.test(url))) continue;
    for (const list of lists) {
      const strong = strongFields(page).map(([field, value]) => [field, value.match(list.pattern)]).find(([, match]) => match);
      if (strong && list.severity === 'veto') {
        evidence.push({ url, list: list.id, name: list.name, field: strong[0], term: strong[1][0] });
        continue;
      }
      const body = strong ? [strong[0], strong[1]] : ['texto', page.data.mainText.match(list.pattern)];
      if (body[1]) {
        const excerpt = excerptAround(page.data.mainText, body[1][0]) || body[1][0];
        review.push({ id: `policy-${list.id}-${hash32(url + list.id).toString(36)}`, kind: 'policy-list', title: `${list.name}: termo "${body[1][0]}" no ${body[0]}`, url, details: `Trecho: "${excerpt}". Só o termo na página não prova violação; confirme se a página oferece isso.`, source: 'lista' });
      }
    }
  }
  return { evidence, review };
}

function excerptAround(text, term) {
  const index = text.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0) return '';
  return text.slice(Math.max(0, index - 80), index + term.length + 80).trim();
}

export function policyVeto(scan) {
  const byPage = new Map();
  for (const item of scan.evidence) byPage.set(item.url, [...(byPage.get(item.url) ?? []), item]);
  return {
    id: 'policy',
    title: 'Sem violação evidente da política do programa',
    status: scan.evidence.length ? 'fail' : 'pass',
    source: 'lista',
    details: scan.evidence.length
      ? `${byPage.size} página(s) com termo proibido no endereço, título, H1 ou descrição.`
      : 'Nenhum termo das listas de conteúdo proibido no endereço, título, H1 ou descrição das páginas. Termos só no corpo do texto e suspeitas da IA vão para revisão humana e não vetam.',
    recommendation: 'Tire do ar ou reescreva as páginas listadas. Download de mídia de terceiros, conteúdo adulto, pirataria e incentivo a cliques em anúncios reprovam o site inteiro.',
    evidence: scan.evidence.map((item) => `${item.url}: ${item.name} ("${item.term}" no ${item.field})`)
  };
}

export function privacyVeto(ctx) {
  const pages = ctx.trust.privacy;
  const results = pages.map((page) => ({ url: page.finalUrl || page.url, ok: ADS_COOKIES.some((pattern) => pattern.test(page.data.text)) }));
  const ok = results.some((item) => item.ok);
  return {
    id: 'privacy-ads-cookies',
    title: 'Política de privacidade cita os cookies de anúncios do Google',
    status: ok ? 'pass' : 'fail',
    source: 'auditor',
    details: !pages.length
      ? 'Nenhuma política de privacidade encontrada no inventário nem nos links das páginas.'
      : ok
        ? `A política em ${results.find((item) => item.ok).url} explica que o Google usa cookies para anúncios.`
        : `${pages.length} política(s) encontrada(s), mas nenhuma diz que o Google usa cookies ou identificadores para exibir anúncios.`,
    recommendation: 'Publique a política de privacidade, linkada no rodapé, dizendo que fornecedores terceiros, incluindo o Google, usam cookies para veicular anúncios com base em visitas anteriores, e como o usuário pode desativar a personalização (Configurações de anúncios do Google).',
    evidence: results.map((item) => `${item.ok ? 'Cita' : 'Não cita'}: ${item.url}`),
    pages: results
  };
}

export function smokeVeto(ctx, smoke) {
  const phase = ctx.settings.phase;
  if (phase < 3) {
    return { id: 'smoke', title: 'Ferramenta principal funciona no smoke test', status: 'not_measured', source: 'smoke', details: `Fase ${phase}: o smoke test e este veto só entram a partir da Fase 3. A nota fica provisória.`, recommendation: 'Na Fase 3, configure adsense.smoke com as ferramentas principais e um arquivo de teste.', evidence: [] };
  }
  if (!smoke.ran) {
    return { id: 'smoke', title: 'Ferramenta principal funciona no smoke test', status: 'not_measured', source: 'smoke', details: smoke.reason, recommendation: 'Configure adsense.smoke e rode com navegador (Chrome instalado ou --chrome-path).', evidence: [] };
  }
  const failed = smoke.results.filter((item) => !item.ok);
  return {
    id: 'smoke',
    title: 'Ferramenta principal funciona no smoke test',
    status: failed.length ? 'fail' : 'pass',
    source: 'smoke',
    details: failed.length ? `${failed.length} de ${smoke.results.length} ferramenta(s) não entregaram o arquivo de resultado.` : `${smoke.results.length} ferramenta(s) carregaram o arquivo de teste, processaram e entregaram o download.`,
    recommendation: 'Corrija as ferramentas que falharam: o revisor do AdSense testa a ferramenta, e uma ferramenta quebrada reprova o site.',
    evidence: smoke.results.map((item) => `${item.ok ? 'OK' : 'Falhou'}: ${item.name} (${item.url})${item.ok ? `, ${item.bytes} bytes em ${item.ms} ms` : `: ${item.reason}`}`)
  };
}

export function humanReviewVetoes(ctx) {
  return [
    { id: 'copied-content', title: 'Conteúdo copiado ou raspado de outros sites', details: 'O auditor não compara o site com o resto da web. Confira se textos, guias e descrições são próprios, por exemplo buscando trechos entre aspas no Google.' },
    { id: 'deceptive-pages', title: 'Páginas enganosas', details: 'Confira se nenhuma página promete o que a ferramenta não faz, imita botões de download ou do sistema, ou esconde que é um anúncio.' }
  ].map((item) => ({ ...item, kind: 'veto', source: 'revisão humana', url: null, hints: hintsFor(item.id, ctx) }));
}

function hintsFor(id, ctx) {
  if (id !== 'deceptive-pages') return [];
  const hints = [];
  for (const page of ctx.html) {
    const fake = page.data.links.filter((link) => /^(?:download|baixar|baixe agora|download now|clique aqui)$/i.test(link.text.trim()) && urlKey(link.href).split('/')[2] !== urlKey(page.finalUrl || page.url).split('/')[2]);
    if (fake.length) hints.push(`${page.finalUrl || page.url}: botão "${fake[0].text}" leva para outro domínio (${fake[0].href})`);
  }
  return hints.slice(0, 20);
}
