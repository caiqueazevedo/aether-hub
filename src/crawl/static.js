import { parseHTML } from 'linkedom';
import { follow, mapLimit, request } from '../core/http.js';
import { extractDom } from './extract.js';
import { isThirdParty } from './urls.js';

export async function createStaticVisitor(config) {
  return {
    mode: 'static',
    async visit(url) {
      const response = await follow(url, { timeoutMs: 15000 });
      const isHtml = (response.headers['content-type'] || '').includes('html');
      const dom = isHtml && response.body ? extractDom(response.finalUrl, parseHTML(response.body).document) : null;
      const resources = dom ? await probeResources(dom, config, response.finalUrl) : [];
      return {
        url,
        finalUrl: response.finalUrl,
        status: response.status,
        error: response.error,
        redirectChain: response.chain,
        headers: response.headers,
        ttfb: response.ttfb,
        htmlBytes: response.bytes,
        isHtml,
        dom,
        requests: resources,
        cookies: response.setCookies.map(parseSetCookie),
        console: null,
        pageErrors: null,
        rendered: null,
        mobile: null,
        axe: null,
        screenshots: null
      };
    },
    async close() {}
  };
}

async function probeResources(dom, config, pageUrl) {
  const urls = [
    ...dom.images.map((image) => ({ url: image.src, type: 'image' })),
    ...dom.scripts.filter((script) => script.src).map((script) => ({ url: script.src, type: 'script' })),
    ...dom.stylesheets.filter(Boolean).map((href) => ({ url: href, type: 'stylesheet' }))
  ].filter((item) => item.url);
  const seen = new Map(urls.map((item) => [item.url, item]));
  return mapLimit([...seen.values()].slice(0, 60), config.links.concurrency, async (item) => {
    const response = await request(item.url, { timeoutMs: config.links.timeoutMs });
    return {
      url: item.url,
      type: item.type,
      status: response.status,
      size: response.bytes,
      contentType: response.headers['content-type'] || '',
      cacheControl: response.headers['cache-control'] || '',
      encoding: response.headers['content-encoding'] || '',
      thirdParty: isThirdParty(item.url, pageUrl),
      failed: response.status === 0 || response.status >= 400 || (item.type === 'image' && /html/.test(response.headers['content-type'] || ''))
    };
  });
}

export function parseSetCookie(header) {
  const [pair, ...attributes] = header.split(';').map((part) => part.trim());
  const [name] = pair.split('=');
  const flags = Object.fromEntries(
    attributes.map((attribute) => {
      const [key, ...value] = attribute.split('=');
      return [key.toLowerCase(), value.join('=') || true];
    })
  );
  return {
    name,
    domain: flags.domain || null,
    secure: Boolean(flags.secure),
    httpOnly: Boolean(flags.httponly),
    sameSite: typeof flags.samesite === 'string' ? flags.samesite : null,
    expires: flags['max-age'] || flags.expires ? 1 : -1
  };
}
