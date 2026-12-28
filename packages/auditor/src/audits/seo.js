import { check, ratioScore, pagesWhere, thresholdScore } from '../core/check.js';
import { lighthouseAverage, failingLighthouseAudits } from '../tools/lighthouse.js';

export default {
  id: 'seo',
  name: 'SEO',
  async run({ pages, lighthouse }) {
    const total = pages.length;
    const checks = [];

    const noTitle = pagesWhere(pages, (page) => !page.dom.title);
    const badTitleLength = pagesWhere(pages, (page) => page.dom.title && (page.dom.title.length < 15 || page.dom.title.length > 65));
    checks.push(check({ id: 'seo-title', title: 'Toda página tem <title>', weight: 5, score: ratioScore(noTitle.length, total), impact: 'high', effort: 'low', pages: noTitle, details: `${noTitle.length} de ${total} páginas sem título.`, recommendation: 'Defina um <title> único e descritivo em cada página.' }));
    checks.push(check({ id: 'seo-title-length', title: 'Títulos com tamanho adequado (15 a 65 caracteres)', weight: 2, score: ratioScore(badTitleLength.length, total), impact: 'low', effort: 'low', pages: badTitleLength, details: `${badTitleLength.length} títulos curtos ou longos demais.`, recommendation: 'Mantenha os títulos entre 30 e 60 caracteres, com a palavra-chave no início.' }));

    const titleGroups = groupBy(pages.filter((page) => page.dom.title), (page) => page.dom.title.toLowerCase());
    const duplicatedTitles = [...titleGroups.values()].filter((group) => group.length > 1).flat().map((page) => page.url);
    checks.push(check({ id: 'seo-title-unique', title: 'Títulos únicos entre páginas', weight: 3, score: ratioScore(duplicatedTitles.length, total), impact: 'medium', effort: 'low', pages: duplicatedTitles, details: `${duplicatedTitles.length} páginas compartilham título com outra.`, recommendation: 'Cada página deve ter um título que descreva o seu próprio conteúdo.' }));

    const noDescription = pagesWhere(pages, (page) => !page.dom.metaDescription);
    const badDescription = pagesWhere(pages, (page) => page.dom.metaDescription && (page.dom.metaDescription.length < 70 || page.dom.metaDescription.length > 160));
    checks.push(check({ id: 'seo-description', title: 'Toda página tem meta description', weight: 4, score: ratioScore(noDescription.length, total), impact: 'medium', effort: 'low', pages: noDescription, details: `${noDescription.length} de ${total} páginas sem meta description.`, recommendation: 'Escreva uma meta description de 70 a 160 caracteres que resuma a página e convide ao clique.' }));
    checks.push(check({ id: 'seo-description-length', title: 'Meta descriptions com tamanho adequado', weight: 1, score: ratioScore(badDescription.length, total - noDescription.length), impact: 'low', effort: 'low', pages: badDescription, details: `${badDescription.length} descriptions fora de 70 a 160 caracteres.`, recommendation: 'Ajuste as descriptions para 70 a 160 caracteres.' }));

    const h1Issues = pagesWhere(pages, (page) => page.dom.headings.filter((heading) => heading.level === 1).length !== 1);
    checks.push(check({ id: 'seo-h1', title: 'Exatamente um H1 por página', weight: 3, score: ratioScore(h1Issues.length, total), impact: 'medium', effort: 'low', pages: h1Issues, details: `${h1Issues.length} páginas sem H1 ou com mais de um.`, recommendation: 'Use um único H1 com o assunto principal da página.' }));

    const skippedLevels = pagesWhere(pages, (page) => page.dom.headings.some((heading, index, list) => index > 0 && heading.level - list[index - 1].level > 1));
    checks.push(check({ id: 'seo-heading-order', title: 'Hierarquia de títulos sem saltos (H2 → H3…)', weight: 1, score: ratioScore(skippedLevels.length, total), impact: 'low', effort: 'low', pages: skippedLevels, details: `${skippedLevels.length} páginas pulam níveis de título.`, recommendation: 'Siga a ordem H1 → H2 → H3 sem pular níveis.' }));

    const noLang = pagesWhere(pages, (page) => !page.dom.lang);
    checks.push(check({ id: 'seo-lang', title: 'Atributo lang no <html>', weight: 2, score: ratioScore(noLang.length, total), impact: 'medium', effort: 'low', pages: noLang, details: `${noLang.length} páginas sem idioma declarado.`, recommendation: 'Adicione lang="pt-BR" (ou o idioma certo) na tag <html>.' }));

    const noCanonical = pagesWhere(pages, (page) => !page.dom.canonical);
    const canonicalElsewhere = pagesWhere(pages, (page) => page.dom.canonical && stripSlash(page.dom.canonical) !== stripSlash(page.finalUrl));
    checks.push(check({ id: 'seo-canonical', title: 'URL canônica declarada', weight: 2, score: ratioScore(noCanonical.length, total), impact: 'medium', effort: 'low', pages: noCanonical, details: `${noCanonical.length} páginas sem <link rel="canonical">.`, recommendation: 'Declare a URL canônica de cada página para evitar conteúdo duplicado.' }));
    if (canonicalElsewhere.length) {
      checks.push(check({ id: 'seo-canonical-target', title: 'Canônica aponta para a própria página', weight: 1, score: ratioScore(canonicalElsewhere.length, total), impact: 'low', effort: 'low', pages: canonicalElsewhere, details: `${canonicalElsewhere.length} páginas apontam a canônica para outra URL. Confira se é intencional.`, recommendation: 'Confirme que a canônica de cada página é a URL que você quer ver no Google.' }));
    }

    const noindex = pagesWhere(pages, (page) => /noindex/i.test(page.dom.robotsMeta || '') || /noindex/i.test(page.headers['x-robots-tag'] || ''));
    checks.push(check({ id: 'seo-noindex', title: 'Páginas indexáveis (sem noindex)', weight: 4, score: ratioScore(noindex.length, total), impact: 'critical', effort: 'low', pages: noindex, details: `${noindex.length} páginas com noindex. Se não for intencional, elas somem do Google.`, recommendation: 'Remova o noindex das páginas que devem aparecer na busca.' }));

    const noOg = pagesWhere(pages, (page) => !page.dom.og['og:title'] || !page.dom.og['og:description'] || !page.dom.og['og:image']);
    checks.push(check({ id: 'seo-open-graph', title: 'Open Graph completo (título, descrição, imagem)', weight: 2, score: ratioScore(noOg.length, total), impact: 'low', effort: 'low', pages: noOg, details: `${noOg.length} páginas sem og:title, og:description ou og:image.`, recommendation: 'Adicione as tags Open Graph para links compartilhados ficarem bonitos em redes e WhatsApp.' }));

    const noSchema = pagesWhere(pages, (page) => !page.dom.jsonLd.some((item) => item.valid));
    const invalidSchema = pagesWhere(pages, (page) => page.dom.jsonLd.some((item) => !item.valid));
    checks.push(check({ id: 'seo-structured-data', title: 'Dados estruturados (JSON-LD)', weight: 2, score: noSchema.length === total ? 0 : ratioScore(noSchema.length, total) * 0.5 + 0.5, impact: 'low', effort: 'medium', pages: noSchema, details: `${noSchema.length} páginas sem JSON-LD.`, recommendation: 'Adicione schema.org (Organization, WebSite, Product, Article, LocalBusiness…) para resultados enriquecidos.' }));
    if (invalidSchema.length) checks.push(check({ id: 'seo-structured-data-valid', title: 'JSON-LD válido', weight: 2, score: 0, impact: 'medium', effort: 'low', pages: invalidSchema, details: 'Há blocos JSON-LD que não são JSON válido.', recommendation: 'Corrija a sintaxe do JSON-LD; blocos inválidos são ignorados pelo Google.' }));

    const badUrls = pagesWhere(pages, (page) => {
      const { pathname } = new URL(page.url);
      return pathname.length > 100 || /[A-Z_]/.test(pathname) || /\s|%20/.test(pathname);
    });
    checks.push(check({ id: 'seo-url-format', title: 'URLs amigáveis (minúsculas, hífens, curtas)', weight: 1, score: ratioScore(badUrls.length, total), impact: 'low', effort: 'medium', pages: badUrls, details: `${badUrls.length} URLs com maiúsculas, underscores, espaços ou longas demais.`, recommendation: 'Use URLs curtas, em minúsculas e com hífens. Ao mudar, crie redirect 301.' }));

    const thinLinks = pagesWhere(pages, (page) => page.dom.links.filter((link) => link.internal).length < 2);
    checks.push(check({ id: 'seo-internal-links', title: 'Links internos suficientes', weight: 1, score: ratioScore(thinLinks.length, total), impact: 'low', effort: 'medium', pages: thinLinks, details: `${thinLinks.length} páginas com menos de 2 links internos.`, recommendation: 'Ligue as páginas entre si para ajudar o Google a descobrir e entender o site.' }));

    const lhScore = lighthouseAverage(lighthouse, 'seo');
    if (lhScore !== null) {
      checks.push(check({ id: 'seo-lighthouse', title: 'Nota de SEO do Lighthouse', weight: 4, score: lhScore / 100, impact: 'medium', effort: 'medium', details: `Média ${Math.round(lhScore)}/100.`, source: 'lighthouse', recommendation: 'Veja os itens de SEO do Lighthouse que falharam.' }));
      for (const failing of failingLighthouseAudits(lighthouse, ['crawlable-anchors', 'link-text', 'is-crawlable', 'robots-txt', 'hreflang', 'http-status-code'])) {
        checks.push(check({ id: `seo-lh-${failing.id}`, title: failing.title, weight: 1, score: failing.score, impact: 'low', effort: 'low', pages: failing.pages, details: failing.displayValue, source: 'lighthouse' }));
      }
    }
    return checks;
  }
};

function groupBy(list, key) {
  const map = new Map();
  for (const item of list) {
    const value = key(item);
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(item);
  }
  return map;
}

function stripSlash(url) {
  return url.replace(/\/+$/, '');
}
