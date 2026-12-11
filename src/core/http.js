const USER_AGENT = 'site-audit/0.1 (+local audit)';

export async function request(url, { method = 'GET', timeoutMs = 8000, readBody = true, headers = {} } = {}) {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      method,
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT, ...headers },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const ttfb = performance.now() - started;
    const body = readBody && method !== 'HEAD' ? await response.text() : (await response.body?.cancel(), '');
    return {
      url,
      status: response.status,
      headers: Object.fromEntries(response.headers),
      setCookies: response.headers.getSetCookie?.() ?? [],
      location: response.headers.get('location'),
      body,
      ttfb,
      bytes: Buffer.byteLength(body),
      error: null
    };
  } catch (error) {
    return { url, status: 0, headers: {}, setCookies: [], location: null, body: '', ttfb: null, bytes: 0, error: error.message };
  }
}

export async function follow(url, options = {}, maxHops = 10) {
  const chain = [];
  let current = url;
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const response = await request(current, options);
    chain.push({ url: current, status: response.status });
    if (response.status >= 300 && response.status < 400 && response.location) {
      current = new URL(response.location, current).href;
      continue;
    }
    return { ...response, finalUrl: current, chain };
  }
  return { url, status: 0, error: 'Too many redirects', chain, finalUrl: current, headers: {}, body: '', setCookies: [] };
}

export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await worker(items[current], current);
    }
  });
  await Promise.all(runners);
  return results;
}
