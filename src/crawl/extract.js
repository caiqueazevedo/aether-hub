export function extractDom(baseUrl, ownerDocument) {
  const doc = ownerDocument || document;
  const attr = (element, name) => (element.hasAttribute(name) ? element.getAttribute(name) : null);
  const text = (element) => (element.textContent || '').replace(/\s+/g, ' ').trim();
  const meta = (selector) => {
    const element = doc.querySelector(selector);
    return element ? attr(element, 'content') : null;
  };
  const resolve = (href) => {
    try {
      return new URL(href, baseUrl).href;
    } catch {
      return null;
    }
  };

  const bodyText = (() => {
    if (!doc.body) return '';
    const visible = typeof doc.body.innerText === 'string' ? doc.body.innerText : '';
    if (visible.trim()) return visible;
    const clone = doc.body.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,template,svg').forEach((node) => node.remove());
    return clone.textContent || '';
  })();

  const origin = new URL(baseUrl).origin;
  const links = [...doc.querySelectorAll('a[href]')].map((anchor) => {
    const href = resolve(attr(anchor, 'href'));
    return {
      href,
      raw: attr(anchor, 'href'),
      text: text(anchor) || attr(anchor, 'aria-label') || attr(anchor, 'title') || (anchor.querySelector('img[alt]') ? anchor.querySelector('img[alt]').getAttribute('alt') : ''),
      rel: attr(anchor, 'rel') || '',
      target: attr(anchor, 'target') || '',
      internal: href ? href.startsWith(origin) : false
    };
  });

  const images = [...doc.querySelectorAll('img')].map((image) => ({
    src: resolve(attr(image, 'src') || attr(image, 'data-src') || ''),
    alt: attr(image, 'alt'),
    role: attr(image, 'role'),
    widthAttr: attr(image, 'width'),
    heightAttr: attr(image, 'height'),
    loading: attr(image, 'loading'),
    srcset: attr(image, 'srcset'),
    inPicture: image.parentElement ? image.parentElement.tagName === 'PICTURE' : false
  }));

  const labelFor = new Set([...doc.querySelectorAll('label[for]')].map((label) => label.getAttribute('for')));
  const fields = [...doc.querySelectorAll('input,select,textarea')].filter((field) => !['hidden', 'submit', 'button', 'reset', 'image'].includes((attr(field, 'type') || '').toLowerCase()));
  const unlabeledFields = fields.filter((field) => {
    if (attr(field, 'aria-label') || attr(field, 'aria-labelledby') || attr(field, 'title')) return false;
    if (field.id && labelFor.has(field.id)) return false;
    return !field.closest('label');
  }).length;

  const forms = [...doc.querySelectorAll('form')].map((form) => ({
    action: resolve(attr(form, 'action') || baseUrl),
    method: (attr(form, 'method') || 'get').toLowerCase(),
    hasPassword: Boolean(form.querySelector('input[type=password]')),
    collectsPersonalData: Boolean(form.querySelector('input[type=email],input[type=tel],input[name*=cpf i],input[name*=phone i],input[name*=email i]'))
  }));

  const buttonsWithoutName = [...doc.querySelectorAll('button,[role=button]')].filter((button) => !text(button) && !attr(button, 'aria-label') && !attr(button, 'aria-labelledby') && !attr(button, 'title')).length;

  const jsonLd = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((script) => {
    try {
      const data = JSON.parse(script.textContent || '');
      const items = Array.isArray(data) ? data : data['@graph'] || [data];
      return { valid: true, types: items.map((item) => item['@type']).flat().filter(Boolean) };
    } catch {
      return { valid: false, types: [] };
    }
  });

  const og = {};
  doc.querySelectorAll('meta[property^="og:"]').forEach((element) => {
    og[element.getAttribute('property')] = element.getAttribute('content');
  });

  const paragraphs = [...doc.querySelectorAll('p')].map(text).filter(Boolean);

  return {
    title: doc.title ? doc.title.trim() : '',
    titleCount: doc.querySelectorAll('title').length,
    metaDescription: meta('meta[name="description" i]'),
    robotsMeta: meta('meta[name="robots" i]'),
    viewport: meta('meta[name="viewport" i]'),
    charset: Boolean(doc.querySelector('meta[charset]') || doc.querySelector('meta[http-equiv="content-type" i]')),
    lang: doc.documentElement ? attr(doc.documentElement, 'lang') : null,
    canonical: (() => {
      const element = doc.querySelector('link[rel="canonical" i]');
      return element ? resolve(attr(element, 'href')) : null;
    })(),
    hreflang: [...doc.querySelectorAll('link[rel="alternate" i][hreflang]')].map((element) => ({ lang: attr(element, 'hreflang'), href: resolve(attr(element, 'href')) })),
    favicon: Boolean(doc.querySelector('link[rel~="icon" i]')),
    headings: [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((heading) => ({ level: Number(heading.tagName[1]), text: text(heading) })),
    og,
    twitterCard: meta('meta[name="twitter:card" i]'),
    jsonLd,
    links,
    images,
    forms,
    fieldCount: fields.length,
    unlabeledFields,
    buttonsWithoutName,
    hasNav: Boolean(doc.querySelector('nav,[role=navigation]')),
    hasMain: Boolean(doc.querySelector('main,[role=main]')),
    hasFooter: Boolean(doc.querySelector('footer,[role=contentinfo]')),
    iframes: [...doc.querySelectorAll('iframe[src]')].map((frame) => resolve(attr(frame, 'src'))),
    scripts: [...doc.querySelectorAll('script')].map((script) => ({ src: attr(script, 'src') ? resolve(attr(script, 'src')) : null, async: script.hasAttribute('async'), defer: script.hasAttribute('defer'), module: attr(script, 'type') === 'module' })),
    stylesheets: [...doc.querySelectorAll('link[rel="stylesheet" i]')].map((link) => resolve(attr(link, 'href'))),
    inlineHandlers: doc.querySelectorAll('[onclick],[onload],[onerror],[onmouseover],[onsubmit]').length,
    text: bodyText.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(),
    paragraphs
  };
}

export function extractRendered() {
  const viewportHeight = window.innerHeight;
  const images = [...document.images].map((image) => {
    const rect = image.getBoundingClientRect();
    return {
      src: image.currentSrc || image.src,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      renderedWidth: Math.round(rect.width),
      renderedHeight: Math.round(rect.height),
      belowFold: rect.top + window.scrollY > viewportHeight,
      complete: image.complete
    };
  });
  return { images };
}

export function extractMobile() {
  const root = document.documentElement;
  const overflow = Math.max(root.scrollWidth, document.body ? document.body.scrollWidth : 0) - window.innerWidth;
  const interactive = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[onclick]')];
  const targets = interactive
    .map((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { rect, visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none', label: (element.textContent || element.getAttribute('aria-label') || element.tagName).trim().slice(0, 40) };
    })
    .filter((target) => target.visible);
  const small = targets.filter((target) => target.rect.width < 24 || target.rect.height < 24);
  const belowRecommended = targets.filter((target) => target.rect.width < 44 || target.rect.height < 44);
  const textNodes = [];
  const walker = document.createTreeWalker(document.body || root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.textContent.trim().length > 2 && node.parentElement) textNodes.push(node.parentElement);
  }
  const elements = [...new Set(textNodes)];
  const smallText = elements.filter((element) => parseFloat(getComputedStyle(element).fontSize) < 12).length;
  return {
    viewportWidth: window.innerWidth,
    overflowPx: Math.max(0, overflow),
    tapTargets: targets.length,
    smallTapTargets: small.length,
    belowRecommendedTapTargets: belowRecommended.length,
    smallTapExamples: small.slice(0, 5).map((target) => target.label),
    textElements: elements.length,
    smallTextElements: smallText
  };
}
