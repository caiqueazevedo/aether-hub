import type { Page } from 'playwright-core';

interface DomNode {
  depth: number;
  tag: string;
  cls: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  bg: string;
  bgImage: string;
  font: string;
  radius: string;
  border: string;
  shadow: string;
  padding: string;
  layout: string;
  opacity: string;
}

// Runs in the page (a string: this project has no DOM types). Visible
// elements in document order with the computed values that decide how they
// look; tests exercise it in a real browser.
const EXTRACT = `(max) => {
  const out = [];
  const sides = ['Top', 'Right', 'Bottom', 'Left'];
  const walk = (el, depth) => {
    if (out.length >= max) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
    const r = el.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0;
    if (visible) {
      const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean).join(' ').slice(0, 80);
      const family = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      out.push({
        depth,
        tag: el.tagName.toLowerCase(),
        cls: (typeof el.className === 'string' ? el.className : '').split(/\\s+/).filter(Boolean).slice(0, 3).join('.'),
        text,
        x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height),
        color: text ? cs.color : '',
        bg: cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? '' : cs.backgroundColor,
        bgImage: cs.backgroundImage === 'none' ? '' : cs.backgroundImage.slice(0, 160),
        font: text ? family + ' ' + cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight + (cs.letterSpacing !== 'normal' ? ' ls ' + cs.letterSpacing : '') + (cs.textTransform !== 'none' ? ' ' + cs.textTransform : '') + ' ' + cs.textAlign : '',
        radius: cs.borderRadius === '0px' ? '' : cs.borderRadius,
        border: sides.filter((s) => cs['border' + s + 'Style'] !== 'none' && cs['border' + s + 'Width'] !== '0px').map((s) => s[0].toLowerCase() + ' ' + cs['border' + s + 'Width'] + ' ' + cs['border' + s + 'Color']).join(', '),
        shadow: cs.boxShadow === 'none' ? '' : cs.boxShadow,
        padding: cs.padding === '0px' ? '' : cs.padding,
        layout: cs.display.includes('flex') ? 'flex ' + cs.flexDirection + (cs.gap !== 'normal' ? ' gap ' + cs.gap : '') + ' justify ' + cs.justifyContent + ' align ' + cs.alignItems
          : cs.display.includes('grid') ? 'grid ' + cs.gridTemplateColumns + (cs.gap !== 'normal' ? ' gap ' + cs.gap : '') : '',
        opacity: cs.opacity !== '1' ? cs.opacity : '',
      });
    }
    for (const child of el.children) walk(child, visible ? depth + 1 : depth);
  };
  walk(document.body, 0);
  return out;
}`;

const MEDIA = new Set(['img', 'svg', 'video', 'canvas', 'input', 'button', 'textarea', 'select', 'a']);

/** Only nodes that show something (text, paint, a box, layout); plain wrappers are noise for the model. */
const shows = (n: DomNode) => Boolean(n.text || n.bg || n.bgImage || n.border || n.radius || n.shadow || n.layout || n.padding || MEDIA.has(n.tag));

function line(n: DomNode): string {
  const name = n.cls ? `${n.tag}.${n.cls}` : n.tag;
  const parts = [`${name}${n.text ? ` "${n.text}"` : ''} ${n.x},${n.y} ${n.w}×${n.h}`];
  if (n.font) parts.push(`${n.font} ${n.color}`);
  if (n.bg) parts.push(`bg ${n.bg}`);
  if (n.bgImage) parts.push(`bg-image ${n.bgImage}`);
  if (n.layout) parts.push(n.layout);
  if (n.padding) parts.push(`pad ${n.padding}`);
  if (n.radius) parts.push(`radius ${n.radius}`);
  if (n.border) parts.push(`border ${n.border}`);
  if (n.shadow) parts.push(`shadow ${n.shadow}`);
  if (n.opacity) parts.push(`opacity ${n.opacity}`);
  return `${'  '.repeat(n.depth)}- ${parts.join(' | ')}`;
}

function tally(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values.filter(Boolean)) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([v, n]) => `${v} (${n}×)`).join('; ') || '—';
}

/**
 * The page as the model needs it to rebuild it exactly: a compact tree of the
 * visible boxes with their computed values, then the distinct values used
 * (the design's tokens in practice).
 */
export async function domSpec(page: Page, maxNodes = 400): Promise<string> {
  const nodes = (await page.evaluate(`(${EXTRACT})(${maxNodes})`)) as DomNode[];
  const shown = nodes.filter(shows);
  const tokens = [
    `colors: ${tally(shown.flatMap((n) => [n.color, n.bg]))}`,
    `text: ${tally(shown.map((n) => n.font.replace(/ (left|right|center|start|end|justify)$/, '')))}`,
    `radii: ${tally(shown.map((n) => n.radius))}`,
    `padding: ${tally(shown.map((n) => n.padding))}`,
    `gaps: ${tally(shown.map((n) => /gap (\S+)/.exec(n.layout)?.[1] ?? ''))}`,
    `shadows: ${tally(shown.map((n) => n.shadow))}`,
  ];
  const truncated = nodes.length >= maxNodes ? `\n_(arvore cortada em ${maxNodes} elementos: o resto esta na imagem e no codigo em source/)_` : '';
  return `${shown.map(line).join('\n')}${truncated}\n\n### Valores usados\n${tokens.map((t) => `- ${t}`).join('\n')}`;
}
