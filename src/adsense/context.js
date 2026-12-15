import { words } from './page.js';
import { DEFAULT_GUIDE_PATTERNS, TRUST_KINDS } from './rules.js';

export function urlKey(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.search = '';
    const path = parsed.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${path}`;
  } catch {
    return url;
  }
}

export function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

const compile = (patterns) => (patterns ?? []).map((pattern) => (pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i')));

export function buildContext({ inventory, settings, categories = [], now = new Date() }) {
  const byKey = new Map();
  for (const page of inventory.pages) {
    byKey.set(urlKey(page.url), page);
    if (page.finalUrl && !byKey.has(urlKey(page.finalUrl))) byKey.set(urlKey(page.finalUrl), page);
  }
  const seenFinal = new Set();
  const html = [];
  for (const page of inventory.pages) {
    if (!page.data || page.status >= 400) continue;
    const finalKey = urlKey(page.finalUrl || page.url);
    if (seenFinal.has(finalKey)) continue;
    seenFinal.add(finalKey);
    html.push(page);
  }

  const toolPatterns = compile(settings.tools);
  const guidePatterns = compile(settings.guides?.length ? settings.guides : DEFAULT_GUIDE_PATTERNS);
  const excludePatterns = compile(settings.exclude);

  const trust = Object.fromEntries(Object.keys(TRUST_KINDS).map((kind) => [kind, []]));
  for (const page of html) {
    const path = pathOf(page.finalUrl || page.url);
    for (const [kind, rule] of Object.entries(TRUST_KINDS)) if (rule.path.test(path)) trust[kind].push(page);
  }
  const trustLinkTargets = Object.fromEntries(Object.keys(TRUST_KINDS).map((kind) => [kind, new Set(trust[kind].map((page) => urlKey(page.finalUrl || page.url)))]));
  for (const page of html) {
    for (const link of page.data.links) {
      if (!link.href.startsWith(inventory.origin)) continue;
      for (const [kind, rule] of Object.entries(TRUST_KINDS)) {
        if (rule.link.test(link.text.trim()) || rule.path.test(pathOf(link.href))) {
          trustLinkTargets[kind].add(urlKey(link.href));
          const target = byKey.get(urlKey(link.href));
          if (target?.data && target.status < 400 && !trust[kind].includes(target)) trust[kind].push(target);
        }
      }
    }
  }

  const trustSet = new Set(Object.values(trust).flat());
  for (const page of html) {
    const url = page.finalUrl || page.url;
    const path = pathOf(url);
    page.excluded = excludePatterns.some((pattern) => pattern.test(url));
    if (trustSet.has(page)) page.kind = 'trust';
    else if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(path)) page.kind = 'home';
    else if (guidePatterns.some((pattern) => pattern.test(path))) page.kind = 'guide';
    else if (toolPatterns.length ? toolPatterns.some((pattern) => pattern.test(url)) : page.data.fileInputs > 0 || page.data.controls >= 3) page.kind = 'tool';
    else page.kind = 'other';
  }
  const active = html.filter((page) => !page.excluded);
  const tools = active.filter((page) => page.kind === 'tool');
  const guides = active.filter((page) => page.kind === 'guide');
  const mainPages = tools.length ? tools : active.filter((page) => page.kind === 'other' || page.kind === 'guide');

  const blockCounts = new Map();
  for (const page of html) for (const block of new Set(page.data.blocks)) blockCounts.set(block, (blockCounts.get(block) ?? 0) + 1);
  const boilerplateMin = Math.max(3, Math.ceil(html.length * settings.boilerplateShare));
  const boilerplate = new Set([...blockCounts].filter(([, count]) => count >= boilerplateMin).map(([block]) => block));
  for (const page of html) {
    const own = page.data.blocks.filter((block) => !boilerplate.has(block));
    const source = own.length || page.data.blocks.length ? own.join(' ') : page.data.mainText;
    page.usefulTokens = words(source);
  }

  const inbound = new Map();
  for (const page of html) {
    const from = urlKey(page.finalUrl || page.url);
    for (const link of page.data.links) {
      const to = urlKey(link.href);
      if (to === from) continue;
      if (!inbound.has(to)) inbound.set(to, new Set());
      inbound.get(to).add(from);
    }
  }

  return { inventory, settings, categories, now, byKey, html, active, tools, guides, mainPages, trust, trustLinkTargets, boilerplate, inbound };
}
