import { parseHTML } from 'linkedom';

const CHROME = 'nav,header,footer,aside,dialog,script,style,noscript,template,svg,[role=navigation],[role=banner],[role=contentinfo],[aria-hidden=true]';
const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,td,th,summary,blockquote,figcaption,pre,label';
const PUB_ID = /ca-pub-\d{10,20}/i;

const clean = (value) => (value || '').replace(/\s+/g, ' ').trim();

export function analyzeHtml(url, html) {
  const { document } = parseHTML(html);
  const attr = (element, name) => (element && element.hasAttribute(name) ? element.getAttribute(name) : null);
  const resolve = (href) => {
    try {
      const target = new URL(href, url);
      target.hash = '';
      return target.href;
    } catch {
      return null;
    }
  };
  const meta = (selector) => attr(document.querySelector(selector), 'content');

  const adsenseMeta = meta('meta[name="google-adsense-account" i]');
  const adScripts = [...document.querySelectorAll('script[src]')].map((script) => attr(script, 'src')).filter((src) => /googlesyndication\.com\/pagead\/js\/adsbygoogle/i.test(src));
  const inlineAdClient = [...document.querySelectorAll('ins.adsbygoogle[data-ad-client]')].map((element) => attr(element, 'data-ad-client'));
  const markers = [
    ...(adsenseMeta ? [{ kind: 'meta', value: (adsenseMeta.match(PUB_ID) || [adsenseMeta])[0] }] : []),
    ...adScripts.map((src) => ({ kind: 'script', value: (src.match(PUB_ID) || [null])[0] })),
    ...inlineAdClient.map((value) => ({ kind: 'ins', value: (value.match(PUB_ID) || [value])[0] }))
  ];

  const main = document.querySelector('main,[role=main],article') || document.body;
  const content = main ? main.cloneNode(true) : null;
  if (content) content.querySelectorAll(CHROME).forEach((node) => node.remove());
  const blocks = content ? [...content.querySelectorAll(BLOCKS)].filter((node) => !node.querySelector(BLOCKS)).map((node) => clean(node.textContent)).filter((text) => text.length >= 3) : [];
  const mainText = clean(content?.textContent);

  const fullBody = document.body ? document.body.cloneNode(true) : null;
  if (fullBody) fullBody.querySelectorAll('script,style,noscript,template,svg').forEach((node) => node.remove());
  const text = clean(fullBody?.textContent);

  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    try {
      const data = JSON.parse(script.textContent || '');
      return (Array.isArray(data) ? data : data['@graph'] || [data]).filter((item) => item && typeof item === 'object');
    } catch {
      return [];
    }
  });
  const ldTypes = jsonLd.flatMap((item) => [item['@type']].flat()).filter(Boolean);
  const pick = (field) => jsonLd.map((item) => item[field]).find((value) => typeof value === 'string') || null;
  const times = [...document.querySelectorAll('time[datetime]')].map((element) => attr(element, 'datetime'));

  const links = [...document.querySelectorAll('a[href]')].map((anchor) => ({
    href: resolve(attr(anchor, 'href')),
    text: clean(anchor.textContent) || attr(anchor, 'aria-label') || '',
    inChrome: Boolean(anchor.closest('nav,header,footer,[role=navigation],[role=contentinfo]'))
  })).filter((link) => link.href && /^https?:/.test(link.href));

  const controls = [...document.querySelectorAll('input,select,textarea,button')].filter((field) => !['hidden', 'submit', 'reset', 'image'].includes((attr(field, 'type') || '').toLowerCase()));
  const tagSequence = document.body ? [...document.body.querySelectorAll('*')].slice(0, 600).map((element) => element.tagName.toLowerCase()) : [];
  const headings = [...document.querySelectorAll('h1,h2,h3,h4')].map((heading) => ({ level: Number(heading.tagName[1]), text: clean(heading.textContent) }));

  return {
    url,
    lang: (attr(document.documentElement, 'lang') || '').toLowerCase() || null,
    title: clean(document.title),
    description: meta('meta[name="description" i]'),
    robots: meta('meta[name="robots" i]'),
    canonical: (() => {
      const href = attr(document.querySelector('link[rel="canonical" i]'), 'href');
      return href ? resolve(href) : null;
    })(),
    hreflang: [...document.querySelectorAll('link[rel="alternate" i][hreflang]')].map((element) => ({ lang: (attr(element, 'hreflang') || '').toLowerCase(), href: resolve(attr(element, 'href')) })).filter((item) => item.href),
    h1: headings.filter((heading) => heading.level === 1).map((heading) => heading.text),
    headings,
    adsense: { meta: adsenseMeta, markers, scriptLoaded: adScripts.length > 0 },
    links,
    controls: controls.length,
    fileInputs: document.querySelectorAll('input[type=file]').length,
    orderedSteps: Math.max(0, ...[...document.querySelectorAll('ol')].map((list) => [...list.children].filter((child) => child.tagName === 'LI').length)),
    detailsCount: document.querySelectorAll('details').length,
    ldTypes,
    dates: {
      published: pick('datePublished') || meta('meta[property="article:published_time" i]') || times[0] || null,
      modified: pick('dateModified') || meta('meta[property="article:modified_time" i]') || null
    },
    persons: jsonLd.filter((item) => [item['@type']].flat().includes('Person')).map((item) => item.name).filter(Boolean),
    scripts: [...document.querySelectorAll('script[src]')].map((script) => resolve(attr(script, 'src'))).filter(Boolean),
    blocks,
    mainText,
    text,
    tagSequence
  };
}

export function words(text) {
  return (text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) || []);
}
