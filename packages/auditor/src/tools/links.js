import { follow, mapLimit } from '../core/http.js';

export async function checkLinks(pages, config, origin) {
  const internal = new Map();
  const external = new Map();
  for (const page of pages) {
    for (const link of page.dom?.links ?? []) {
      if (!link.href || !/^https?:/.test(link.href)) continue;
      const url = link.href.split('#')[0];
      const target = url.startsWith(origin) ? internal : external;
      if (!target.has(url)) target.set(url, new Set());
      target.get(url).add(page.url);
    }
  }
  const crawled = new Map(pages.map((page) => [page.url, page]));
  const internalResults = await mapLimit([...internal.keys()], config.links.concurrency, async (url) => {
    const known = crawled.get(url);
    if (known) return { url, status: known.status, chain: known.redirectChain, from: [...internal.get(url)] };
    const response = await follow(url, { method: 'GET', readBody: false, timeoutMs: config.links.timeoutMs });
    return { url, status: response.status, chain: response.chain, error: response.error, from: [...internal.get(url)] };
  });
  const externalList = config.links.checkExternal ? [...external.keys()].slice(0, config.links.maxExternal) : [];
  const externalResults = await mapLimit(externalList, config.links.concurrency, async (url) => {
    let response = await follow(url, { method: 'HEAD', readBody: false, timeoutMs: config.links.timeoutMs });
    if ([0, 403, 405, 501].includes(response.status)) response = await follow(url, { method: 'GET', readBody: false, timeoutMs: config.links.timeoutMs });
    return { url, status: response.status, chain: response.chain, error: response.error, from: [...external.get(url)] };
  });
  return { internal: internalResults, external: externalResults, externalTotal: external.size };
}
