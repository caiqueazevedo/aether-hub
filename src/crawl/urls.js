const ASSET_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|json|xml|txt|pdf|zip|gz|mp4|webm|mp3|wav|woff2?|ttf|otf|eot)$/i;

export function normalizeUrl(href, base, keepQuery = false) {
  try {
    const url = new URL(href, base);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.hash = '';
    if (!keepQuery) url.search = '';
    return url.href;
  } catch {
    return null;
  }
}

export function isSameOrigin(url, origin) {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

export function isPageUrl(url) {
  try {
    return !ASSET_EXTENSIONS.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function matchesAny(url, patterns) {
  return patterns.some((pattern) => new RegExp(pattern).test(url));
}

export function parseSitemapLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => match[1].replace(/&amp;/g, '&'));
}

export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function registrableDomain(host) {
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const secondLevel = ['com', 'net', 'org', 'gov', 'edu', 'co'];
  if (parts.at(-1).length === 2 && secondLevel.includes(parts.at(-2))) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

export function isThirdParty(url, siteOrigin) {
  const host = hostOf(url);
  const siteHost = hostOf(siteOrigin);
  if (!host || !siteHost) return false;
  if (['localhost', '127.0.0.1', '0.0.0.0'].includes(siteHost)) return host !== siteHost;
  return registrableDomain(host) !== registrableDomain(siteHost);
}
