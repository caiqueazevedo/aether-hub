import { mapLimit, follow, request } from '../core/http.js';
import { isPageUrl, normalizeUrl, parseSitemapLocs } from '../crawl/urls.js';
import { analyzeHtml } from './page.js';

export function parseSitemapAlternates(xml) {
  const alternates = [];
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const loc = (match[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1];
    if (!loc) continue;
    for (const link of match[1].matchAll(/<xhtml:link\b[^>]*>/gi)) {
      const lang = (link[0].match(/hreflang="([^"]+)"/i) || [])[1];
      const href = (link[0].match(/href="([^"]+)"/i) || [])[1];
      if (lang && href) alternates.push({ loc: loc.replace(/&amp;/g, '&'), lang: lang.toLowerCase(), href: href.replace(/&amp;/g, '&') });
    }
  }
  return alternates;
}

export function parseLastmods(xml) {
  const map = new Map();
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const loc = (match[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1];
    const lastmod = (match[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i) || [])[1];
    if (loc && lastmod) map.set(loc.replace(/&amp;/g, '&'), lastmod);
  }
  return map;
}

export function robotsBlocks(robotsText, agent) {
  if (!robotsText) return false;
  const groups = [];
  let current = null;
  for (const raw of robotsText.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const [key, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    if (/^user-agent$/i.test(key)) {
      if (!current || current.rules.length) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
    } else if (current && /^(dis)?allow$/i.test(key)) {
      current.rules.push({ allow: /^allow$/i.test(key), path: value });
    }
  }
  const name = agent.toLowerCase();
  const group = groups.find((item) => item.agents.includes(name)) || groups.find((item) => item.agents.includes('*'));
  if (!group) return false;
  const root = group.rules.filter((rule) => rule.path === '/' || rule.path === '/*');
  return root.some((rule) => !rule.allow) && !group.rules.some((rule) => rule.allow && (rule.path === '/' || rule.path === ''));
}

export async function buildInventory(config, origin, { log = () => {} } = {}) {
  const settings = config.adsense;
  const robots = await request(new URL('/robots.txt', origin).href);
  const robotsText = robots.status === 200 && !/<html/i.test(robots.body) ? robots.body : null;
  const declared = robotsText ? [...robotsText.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((match) => match[1]) : [];
  const queue = declared.length ? [...declared] : [new URL('/sitemap.xml', origin).href];
  const sitemaps = [];
  const seenSitemaps = new Set();
  const locs = new Map();
  const alternates = [];
  const lastmods = new Map();
  const fromIndex = new Set();
  while (queue.length && sitemaps.length < settings.maxSitemaps) {
    const url = queue.shift();
    if (seenSitemaps.has(url)) continue;
    seenSitemaps.add(url);
    const response = await request(url, { timeoutMs: 15000 });
    const isIndex = /<sitemapindex/i.test(response.body);
    const valid = response.status === 200 && (isIndex || /<urlset/i.test(response.body));
    const entries = valid ? parseSitemapLocs(response.body) : [];
    sitemaps.push({ url, status: response.status, valid, index: isIndex, entries: entries.length, declaredInRobots: declared.includes(url) });
    if (!valid) continue;
    if (isIndex) {
      for (const entry of entries) fromIndex.add(entry);
      queue.push(...entries);
      continue;
    }
    for (const loc of entries) if (!locs.has(loc)) locs.set(loc, url);
    alternates.push(...parseSitemapAlternates(response.body));
    for (const [loc, lastmod] of parseLastmods(response.body)) lastmods.set(loc, lastmod);
  }
  for (const item of sitemaps) item.inIndex = fromIndex.has(item.url);

  const pages = new Map();
  const fromSitemap = new Set();
  const pending = [];
  const add = (url, source) => {
    const normalized = normalizeUrl(url, origin, false);
    if (!normalized || new URL(normalized).origin !== origin || !isPageUrl(normalized)) return;
    if (source === 'sitemap') fromSitemap.add(normalized);
    if (pages.has(normalized) || pending.includes(normalized)) return;
    if (pages.size + pending.length >= settings.maxPages) return;
    pending.push(normalized);
  };
  add(config.url, 'start');
  for (const loc of locs.keys()) add(loc, 'sitemap');
  for (const path of settings.include ?? []) add(new URL(path, origin).href, 'config');

  let fetched = 0;
  while (pending.length) {
    const batch = pending.splice(0, pending.length);
    const results = await mapLimit(batch, settings.concurrency, async (url) => {
      const response = await follow(url, { timeoutMs: 15000 });
      const isHtml = /html/i.test(response.headers?.['content-type'] || '') && Boolean(response.body);
      return { url, response, isHtml };
    });
    for (const { url, response, isHtml } of results) {
      fetched += 1;
      const finalUrl = normalizeUrl(response.finalUrl, origin, false) || url;
      const page = { url, finalUrl, status: response.status, error: response.error ?? null, redirected: finalUrl !== url, inSitemap: fromSitemap.has(url), xRobots: response.headers?.['x-robots-tag'] || null, data: null };
      if (isHtml && response.status < 400) page.data = analyzeHtml(response.finalUrl || url, response.body);
      pages.set(url, page);
      if (page.data) for (const link of page.data.links) add(link.href, 'link');
    }
    log(`  inventário: ${fetched} URL(s) lidas`);
  }
  const inventory = [...pages.values()];
  for (const page of inventory) page.inSitemap = fromSitemap.has(page.url);
  return {
    origin,
    robots: { status: robots.status, text: robotsText, declaredSitemaps: declared },
    sitemaps,
    sitemapUrls: [...fromSitemap],
    alternates,
    lastmods: Object.fromEntries(lastmods),
    pages: inventory,
    truncated: pages.size >= settings.maxPages
  };
}
