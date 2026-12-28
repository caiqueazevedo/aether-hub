import { check, ratioScore, skipped } from '../core/check.js';
import { normalizeUrl } from '../crawl/urls.js';

export default {
  id: 'technical',
  name: 'Técnico',
  async run({ pages, allPages, discovery, links, notFound, config }) {
    const checks = [];
    const robots = discovery.robots;
    checks.push(check({ id: 'tech-robots', title: 'robots.txt presente', weight: 2, score: robots.text ? 1 : 0, impact: 'medium', effort: 'low', details: robots.text ? '' : `/robots.txt respondeu ${robots.status}.`, recommendation: 'Publique um robots.txt com a linha Sitemap: apontando para o sitemap.' }));
    if (robots.text) {
      const blocksAll = /user-agent:\s*\*[\s\S]*?^\s*disallow:\s*\/\s*$/im.test(robots.text);
      checks.push(check({ id: 'tech-robots-blocking', title: 'robots.txt não bloqueia o site inteiro', weight: 4, score: blocksAll ? 0 : 1, impact: 'critical', effort: 'low', details: blocksAll ? 'Há "Disallow: /" para todos os robôs.' : '', recommendation: 'Remova o "Disallow: /" geral se o site deve aparecer em buscadores.' }));
      checks.push(check({ id: 'tech-robots-sitemap', title: 'robots.txt indica o sitemap', weight: 1, score: /^\s*sitemap:/im.test(robots.text) ? 1 : 0, impact: 'low', effort: 'low', recommendation: 'Adicione "Sitemap: https://seu-dominio/sitemap.xml" no robots.txt.' }));
    }

    const validSitemaps = discovery.sitemaps.filter((sitemap) => sitemap.valid);
    checks.push(check({ id: 'tech-sitemap', title: 'Sitemap XML válido', weight: 3, score: validSitemaps.length ? 1 : 0, impact: 'medium', effort: 'low', details: validSitemaps.length ? `${discovery.sitemapLocs.length} URLs no sitemap.` : 'Nenhum sitemap XML válido encontrado.', recommendation: 'Gere um sitemap.xml com todas as páginas indexáveis.' }));
    if (validSitemaps.length) {
      const origin = discovery.origin;
      const locs = new Set(discovery.sitemapLocs.map((loc) => normalizeUrl(loc, origin)));
      const missing = pages.filter((page) => page.status === 200 && !/noindex/i.test(page.dom.robotsMeta || '') && !locs.has(normalizeUrl(page.finalUrl, origin)));
      checks.push(check({ id: 'tech-sitemap-coverage', title: 'Páginas encontradas estão no sitemap', weight: 2, score: ratioScore(missing.length, pages.length), impact: 'low', effort: 'low', pages: missing.map((page) => page.url), recommendation: 'Inclua no sitemap todas as páginas que devem ser indexadas.' }));
      const brokenLocs = allPages.filter((page) => locs.has(normalizeUrl(page.url, origin)) && page.status >= 400);
      if (brokenLocs.length) checks.push(check({ id: 'tech-sitemap-broken', title: 'Sitemap sem URLs com erro', weight: 2, score: 0, impact: 'medium', effort: 'low', pages: brokenLocs.map((page) => page.url), recommendation: 'Remova do sitemap as URLs que dão erro ou redirecionam.' }));
    }

    const errorPages = allPages.filter((page) => page.status >= 400 || page.status === 0);
    checks.push(check({ id: 'tech-status', title: 'Páginas respondem sem erro', weight: 4, score: ratioScore(errorPages.length, allPages.length), impact: 'critical', effort: 'medium', pages: errorPages.map((page) => page.url), items: errorPages.map((page) => `${page.url} → ${page.status || page.error}`), recommendation: 'Corrija as páginas com erro 4xx/5xx.' }));

    const internalBroken = links.internal.filter((link) => link.status >= 400 || link.status === 0);
    checks.push(check({ id: 'tech-broken-internal', title: 'Links internos sem erro', weight: 5, score: ratioScore(internalBroken.length, links.internal.length), impact: 'high', effort: 'low', pages: [...new Set(internalBroken.flatMap((link) => link.from))], items: internalBroken.map((link) => `${link.url} → ${link.status || link.error} (em ${link.from.slice(0, 3).join(', ')})`), details: `${internalBroken.length} de ${links.internal.length} links internos quebrados.`, recommendation: 'Corrija ou remova os links quebrados.' }));

    if (config.links.checkExternal) {
      const externalBroken = links.external.filter((link) => link.status >= 400 && ![401, 403, 429, 999].includes(link.status) || (link.status === 0 && link.error && !/timeout|aborted/i.test(link.error)));
      checks.push(check({ id: 'tech-broken-external', title: 'Links externos sem erro', weight: 2, score: ratioScore(externalBroken.length, links.external.length), impact: 'medium', effort: 'low', pages: [...new Set(externalBroken.flatMap((link) => link.from))], items: externalBroken.map((link) => `${link.url} → ${link.status || link.error}`), details: `${externalBroken.length} de ${links.external.length} links externos verificados com erro${links.externalTotal > links.external.length ? ` (limite de ${links.external.length} de ${links.externalTotal})` : ''}.`, recommendation: 'Atualize ou remova links externos que não existem mais.' }));
    } else {
      checks.push(skipped('tech-broken-external', 'Links externos sem erro', 'Verificação de links externos desligada.'));
    }

    const redirected = links.internal.filter((link) => link.chain && link.chain.length > 1 && link.status < 400);
    const longChains = redirected.filter((link) => link.chain.length > 2);
    checks.push(check({ id: 'tech-internal-redirects', title: 'Links internos apontam direto para o destino', weight: 2, score: ratioScore(redirected.length, links.internal.length), impact: 'low', effort: 'low', pages: [...new Set(redirected.flatMap((link) => link.from))], items: redirected.slice(0, 20).map((link) => link.chain.map((hop) => `${hop.url} (${hop.status})`).join(' → ')), details: `${redirected.length} links internos passam por redirect.`, recommendation: 'Atualize os links para a URL final.' }));
    if (longChains.length) checks.push(check({ id: 'tech-redirect-chains', title: 'Sem cadeias de redirect', weight: 2, score: 0, impact: 'medium', effort: 'low', items: longChains.map((link) => link.chain.map((hop) => hop.url).join(' → ')), recommendation: 'Redirecione direto para o destino final em um único salto.' }));

    if (notFound) {
      checks.push(check({ id: 'tech-soft-404', title: 'URL inexistente responde 404', weight: 3, score: notFound.status === 404 || notFound.status === 410 ? 1 : 0, impact: 'medium', effort: 'low', details: `Uma URL inexistente respondeu ${notFound.status}.`, recommendation: 'Configure o servidor para responder 404 em páginas que não existem (evita "soft 404").' }));
    }

    const noCharset = pages.filter((page) => !page.dom.charset && !/charset=/i.test(page.headers['content-type'] || ''));
    checks.push(check({ id: 'tech-charset', title: 'Codificação de caracteres declarada', weight: 1, score: ratioScore(noCharset.length, pages.length), impact: 'low', effort: 'low', pages: noCharset.map((page) => page.url), recommendation: 'Adicione <meta charset="utf-8"> no início do <head>.' }));

    const multipleTitles = pages.filter((page) => page.dom.titleCount > 1);
    if (multipleTitles.length) checks.push(check({ id: 'tech-multiple-title', title: 'Um único <title> por página', weight: 1, score: ratioScore(multipleTitles.length, pages.length), impact: 'low', effort: 'low', pages: multipleTitles.map((page) => page.url) }));

    const badHreflang = pages.filter((page) => page.dom.hreflang.some((entry) => !/^([a-z]{2}(-[A-Za-z]{2})?|x-default)$/.test(entry.lang || '') || !entry.href));
    if (pages.some((page) => page.dom.hreflang.length)) checks.push(check({ id: 'tech-hreflang', title: 'hreflang válido', weight: 1, score: ratioScore(badHreflang.length, pages.length), impact: 'low', effort: 'low', pages: badHreflang.map((page) => page.url) }));
    return checks;
  }
};
