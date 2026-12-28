import { request } from '../core/http.js';
import { isPageUrl, isSameOrigin, matchesAny, normalizeUrl, parseSitemapLocs } from './urls.js';
import { createStaticVisitor } from './static.js';

export async function createVisitor(config, outputDir, log) {
  if (config.browser.enabled) {
    try {
      const { createBrowserVisitor } = await import('./browser.js');
      return await createBrowserVisitor(config, outputDir, log);
    } catch (error) {
      log(`Navegador indisponível (${error.message.split('\n')[0]}). Seguindo em modo estático, sem JavaScript. Para o modo completo, rode npx playwright install chromium ou indique o Chrome instalado com --chrome-path.`);
    }
  }
  return createStaticVisitor(config);
}

export async function discoverSite(config) {
  const origin = new URL(config.url).origin;
  const robots = await request(new URL('/robots.txt', origin).href);
  const robotsText = robots.status === 200 && !/<html/i.test(robots.body) ? robots.body : null;
  const sitemapUrls = robotsText ? [...robotsText.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((match) => match[1]) : [];
  if (!sitemapUrls.length) sitemapUrls.push(new URL('/sitemap.xml', origin).href);

  const sitemaps = [];
  const locs = [];
  const queue = [...sitemapUrls];
  while (queue.length && sitemaps.length < 20) {
    const url = queue.shift();
    const response = await request(url);
    const isXml = response.status === 200 && /<(urlset|sitemapindex)/i.test(response.body);
    sitemaps.push({ url, status: response.status, valid: isXml });
    if (!isXml) continue;
    const entries = parseSitemapLocs(response.body);
    if (/<sitemapindex/i.test(response.body)) queue.push(...entries);
    else locs.push(...entries);
  }
  return { origin, robots: { status: robots.status, text: robotsText }, sitemaps, sitemapLocs: [...new Set(locs)] };
}

export async function crawl(config, visitor, discovery, log) {
  const { origin } = discovery;
  const keep = config.crawl.keepQuery;
  const accepted = (url) => url && isSameOrigin(url, origin) && isPageUrl(url) && !matchesAny(url, config.crawl.exclude);
  const queue = [config.url, ...config.crawl.include.map((path) => normalizeUrl(path, origin, keep))];
  if (config.crawl.useSitemap) queue.push(...discovery.sitemapLocs.map((loc) => normalizeUrl(loc, origin, keep)));
  const seen = new Set();
  const pages = [];
  while (queue.length && pages.length < config.crawl.maxPages) {
    const url = normalizeUrl(queue.shift(), origin, keep);
    if (!accepted(url) || seen.has(url)) continue;
    seen.add(url);
    log(`  [${pages.length + 1}/${config.crawl.maxPages}] ${url}`);
    const snapshot = await visitor.visit(url);
    if (snapshot.finalUrl && !isSameOrigin(snapshot.finalUrl, origin)) {
      log(`    ignorada: redireciona para outro site (${new URL(snapshot.finalUrl).host})`);
      continue;
    }
    const finalUrl = normalizeUrl(snapshot.finalUrl, origin, keep);
    if (finalUrl && finalUrl !== url) {
      if (seen.has(finalUrl) && snapshot.status < 400) continue;
      seen.add(finalUrl);
    }
    pages.push(snapshot);
    for (const link of snapshot.dom?.links ?? []) {
      const next = normalizeUrl(link.href, origin, keep);
      if (accepted(next) && !seen.has(next)) queue.push(next);
    }
  }
  return pages;
}
