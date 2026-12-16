export function scaleText(factor) {
  const elements = [...document.querySelectorAll('body, body *')];
  const sizes = elements.map((element) => {
    const style = getComputedStyle(element);
    return { element, fontSize: parseFloat(style.fontSize), lineHeight: style.lineHeight };
  });
  for (const { element, fontSize, lineHeight } of sizes) {
    if (!Number.isFinite(fontSize)) continue;
    element.style.setProperty('font-size', `${fontSize * factor}px`, 'important');
    if (lineHeight.endsWith('px')) element.style.setProperty('line-height', `${parseFloat(lineHeight) * factor}px`, 'important');
  }
  return sizes.length;
}

export function measureResponsive(options = {}) {
  const longWordMin = options.longWordMin ?? 25;
  const minFontPx = options.minFontPx ?? 12;
  const maxExamples = options.maxExamples ?? 6;
  const maxElements = options.maxElements ?? 5000;
  const root = document.documentElement;
  const body = document.body;
  const vw = root.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const scroller = document.scrollingElement || root;
  const overflowPx = Math.max(0, Math.round(scroller.scrollWidth - vw));
  const clipsX = (style) => ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX);
  const clipsY = (style) => ['hidden', 'clip'].includes(style.overflowY);
  const bodyClips = clipsX(getComputedStyle(root)) || (body ? clipsX(getComputedStyle(body)) : false);

  const describe = (element) => {
    let label = element.tagName.toLowerCase();
    if (element.id) label += `#${element.id}`;
    const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    if (classes.length) label += `.${classes.join('.')}`;
    const text = (element.innerText || element.getAttribute('alt') || element.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 50);
    return text ? `${label} "${text}"` : label;
  };
  const visible = (element, style, rect) => style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.01 && rect.width > 0 && rect.height > 0;
  const clippingAncestor = (element) => {
    for (let node = element.parentElement; node && node !== body && node !== root; node = node.parentElement) {
      if (clipsX(getComputedStyle(node))) return node;
    }
    return null;
  };
  const inFixed = (element) => {
    for (let node = element; node && node !== body; node = node.parentElement) {
      if (getComputedStyle(node).position === 'fixed') return true;
    }
    return false;
  };

  const hasContent = (element) => {
    if (['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A', 'TABLE'].includes(element.tagName)) return true;
    if (element.querySelector('img, video, canvas, iframe, input, select, textarea, button, a[href], table')) return true;
    return (element.innerText || '').trim().length > 0;
  };

  const elements = body ? [...body.querySelectorAll('*')].slice(0, maxElements) : [];
  const offenders = new Set();
  const offenderInfo = new Map();
  for (const element of elements) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'BR'].includes(element.tagName)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.right <= vw + 1 && rect.left >= -1) continue;
    const style = getComputedStyle(element);
    if (!visible(element, style, rect)) continue;
    if (rect.right <= 0 || (rect.left >= vw && !bodyClips && overflowPx === 0)) continue;
    if (inFixed(element) && (rect.left >= vw || rect.right <= 0)) continue;
    if (element.closest('[aria-hidden="true"], [inert]')) continue;
    const clipper = clippingAncestor(element);
    if (clipper) continue;
    offenders.add(element);
    offenderInfo.set(element, { element: describe(element), right: Math.round(rect.right), width: Math.round(rect.width), beyondPx: Math.round(Math.max(rect.right - vw, -rect.left)), fixed: inFixed(element), content: hasContent(element) });
  }
  const rootOffenders = [...offenders].filter((element) => !offenders.has(element.parentElement));
  const wide = rootOffenders.map((element) => offenderInfo.get(element)).sort((a, b) => b.beyondPx - a.beyondPx);

  const longWords = [];
  const walker = body ? document.createTreeWalker(body, NodeFilter.SHOW_TEXT) : null;
  const tokenPattern = new RegExp(`\\S{${longWordMin},}`, 'g');
  let textNode;
  let longWordCount = 0;
  while (walker && (textNode = walker.nextNode())) {
    const text = textNode.nodeValue;
    if (!text || text.length < longWordMin) continue;
    const tokens = text.match(tokenPattern);
    if (!tokens) continue;
    const parent = textNode.parentElement;
    if (!parent || parent.closest('script, style, noscript, pre, code, textarea')) continue;
    const parentStyle = getComputedStyle(parent);
    if (parentStyle.display === 'none' || parentStyle.visibility === 'hidden') continue;
    let block = parent;
    while (block && block !== body && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
    const blockRect = (block || parent).getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const rects = [...range.getClientRects()];
    const limit = Math.min(vw, blockRect.right);
    const overflow = rects.some((rect) => rect.right > limit + 1);
    if (!overflow) continue;
    const blockStyle = getComputedStyle(block || parent);
    const clipper = clippingAncestor(parent);
    const breaks = ['anywhere', 'break-word'].includes(blockStyle.overflowWrap) || ['break-all', 'break-word'].includes(blockStyle.wordBreak);
    if (breaks && !rects.some((rect) => rect.right > vw + 1)) continue;
    longWordCount += 1;
    if (longWords.length < maxExamples) {
      const token = tokens.sort((a, b) => b.length - a.length)[0];
      longWords.push({ text: token.length > 60 ? `${token.slice(0, 57)}…` : token, length: token.length, isLink: Boolean(parent.closest('a')), element: describe(block || parent), beyondScreen: rects.some((rect) => rect.right > vw + 1), hidden: Boolean(clipper) || bodyClips });
    }
  }

  let textElements = 0;
  let smallText = 0;
  const smallTextExamples = [];
  const bodySizes = [];
  const clippedText = [];
  for (const element of elements) {
    const ownText = [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.nodeValue).join('').replace(/\s+/g, ' ').trim();
    if (!ownText) continue;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if (!visible(element, style, rect)) continue;
    if (element.closest('[aria-hidden="true"]')) continue;
    textElements += 1;
    const size = parseFloat(style.fontSize);
    if (size < minFontPx) {
      smallText += 1;
      if (smallTextExamples.length < maxExamples) smallTextExamples.push(`${describe(element)} (${size.toFixed(1)}px)`);
    }
    if (['P', 'LI', 'DD', 'BLOCKQUOTE', 'TD'].includes(element.tagName) || (element.tagName === 'DIV' && ownText.length > 80)) bodySizes.push({ size, weight: ownText.length });
    const truncatedOnPurpose = style.textOverflow === 'ellipsis' || (style.webkitLineClamp && style.webkitLineClamp !== 'none');
    if (!truncatedOnPurpose && ownText.length > 15 && element.childElementCount <= 3) {
      const hidesX = (box) => { const boxStyle = getComputedStyle(box); return clipsX(boxStyle) && boxStyle.overflowX !== 'auto' && boxStyle.overflowX !== 'scroll'; };
      let hiddenY = clipsY(style) ? element.scrollHeight - element.clientHeight : 0;
      let hiddenX = hidesX(element) ? element.scrollWidth - element.clientWidth : 0;
      let box = element;
      for (let depth = 0; depth < 2 && hiddenY <= 2 && hiddenX <= 2 && box.parentElement && box.parentElement !== body; depth += 1) {
        box = box.parentElement;
        const boxRect = box.getBoundingClientRect();
        if (clipsY(getComputedStyle(box))) hiddenY = Math.round(rect.bottom - boxRect.bottom);
        if (hidesX(box)) hiddenX = Math.round(rect.right - boxRect.right);
      }
      const cutY = hiddenY > 2;
      const cutX = hiddenX > 2;
      if ((cutY || cutX) && clippedText.length < 200) clippedText.push(`${describe(element)} (${cutY ? `${hiddenY}px de altura` : `${hiddenX}px de largura`} escondidos)`);
    }
  }
  bodySizes.sort((a, b) => a.size - b.size);
  let bodyFontPx = null;
  const totalWeight = bodySizes.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight) {
    let accumulated = 0;
    for (const item of bodySizes) {
      accumulated += item.weight;
      if (accumulated >= totalWeight / 2) {
        bodyFontPx = item.size;
        break;
      }
    }
  }

  const images = { total: 0, overflowing: [], distorted: [], blurry: [] };
  for (const image of document.images) {
    const style = getComputedStyle(image);
    const rect = image.getBoundingClientRect();
    if (!visible(image, style, rect) || rect.width < 24 || rect.height < 24) continue;
    images.total += 1;
    const name = (image.currentSrc || image.src || '').split('/').pop().split('?')[0].slice(0, 60) || describe(image);
    const parentRect = image.parentElement ? image.parentElement.getBoundingClientRect() : null;
    if ((rect.right > vw + 1 || (parentRect && rect.width > parentRect.width + 1 && !clippingAncestor(image))) && images.overflowing.length < maxExamples * 3) images.overflowing.push(`${name} (${Math.round(rect.width)}px numa área de ${Math.round(Math.min(vw, parentRect?.width ?? vw))}px)`);
    const isVector = /\.svg(\?|$)/i.test(image.currentSrc || image.src || '');
    if (image.naturalWidth && image.naturalHeight && !isVector) {
      const fit = style.objectFit;
      if (fit === 'fill' || !fit) {
        const rendered = rect.width / rect.height;
        const natural = image.naturalWidth / image.naturalHeight;
        const diff = Math.abs(rendered - natural) / natural;
        if (diff > 0.05 && images.distorted.length < maxExamples * 3) images.distorted.push(`${name} (${Math.round(diff * 100)}% fora da proporção)`);
      }
      const needed = rect.width * dpr;
      if (needed > image.naturalWidth * 1.5 && images.blurry.length < maxExamples * 3) images.blurry.push(`${name} (${image.naturalWidth}px para ${Math.round(needed)}px físicos)`);
    }
  }

  const intervals = [];
  for (const element of elements) {
    const style = getComputedStyle(element);
    if (style.position !== 'fixed' && style.position !== 'sticky') continue;
    const rect = element.getBoundingClientRect();
    if (!visible(element, style, rect)) continue;
    if (rect.width < vw * 0.5 || rect.bottom <= 0 || rect.top >= vh) continue;
    if (style.position === 'sticky' && style.top === 'auto' && style.bottom === 'auto') continue;
    intervals.push({ top: Math.max(0, rect.top), bottom: Math.min(vh, rect.bottom), element: describe(element) });
  }
  intervals.sort((a, b) => a.top - b.top);
  let covered = 0;
  let end = -1;
  for (const interval of intervals) {
    const start = Math.max(interval.top, end);
    if (interval.bottom > start) covered += interval.bottom - start;
    end = Math.max(end, interval.bottom);
  }

  return {
    viewport: { width: vw, height: vh, dpr },
    overflowPx,
    bodyClips,
    wideElements: wide.slice(0, maxExamples),
    wideElementCount: wide.length,
    longWords,
    longWordCount,
    textElements,
    smallText,
    smallTextExamples,
    bodyFontPx,
    clippedText: clippedText.slice(0, maxExamples),
    clippedTextCount: clippedText.length,
    images,
    fixedCoverage: vh ? Math.round((covered / vh) * 100) / 100 : 0,
    fixedElements: intervals.slice(0, maxExamples).map((item) => item.element)
  };
}
