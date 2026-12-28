import test from 'node:test';
import assert from 'node:assert/strict';
import { crawl } from '../src/crawl/index.js';

const config = { url: 'https://site.test/', crawl: { keepQuery: false, include: [], exclude: [], useSitemap: false, maxPages: 10 } };
const page = (url, finalUrl, links = []) => ({ url, finalUrl, status: 200, dom: { links: links.map((href) => ({ href })) } });

test('skips pages that redirect to another site and does not follow their links', async () => {
  const visits = {
    'https://site.test/': page('https://site.test/', 'https://site.test/', ['/about/', '/api/checkout']),
    'https://site.test/about/': page('https://site.test/about/', 'https://site.test/about/'),
    'https://site.test/api/checkout': page('https://site.test/api/checkout', 'https://checkout.pay.test/abc', ['https://site.test/hidden/'])
  };
  const visited = [];
  const visitor = { visit: async (url) => { visited.push(url); return visits[url]; } };
  const pages = await crawl(config, visitor, { origin: 'https://site.test', sitemapLocs: [] }, () => {});
  assert.deepEqual(pages.map((item) => item.url), ['https://site.test/', 'https://site.test/about/']);
  assert.ok(!visited.includes('https://site.test/hidden/'));
});
