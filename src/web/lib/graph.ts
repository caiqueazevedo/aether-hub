import type { AgentSummary } from '../../shared/types';

export interface GraphLink {
  from: string;
  to: string;
  kind: 'hierarchy' | 'peer';
  active: boolean;
}

/**
 * The links of a group of agents. Hierarchy comes from `parentSlug`, pointing
 * from the superior to the subordinate; a parent outside the group draws no
 * link. A link is active while both ends are working: the superior is waiting
 * on work it handed down. There is no peer data yet.
 */
export function deriveLinks(agents: AgentSummary[]): GraphLink[] {
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  return agents.flatMap((a) => {
    const parent = a.parentSlug ? bySlug.get(a.parentSlug) : undefined;
    if (!parent) return [];
    return [{ from: parent.slug, to: a.slug, kind: 'hierarchy' as const, active: parent.status === 'working' && a.status === 'working' }];
  });
}

export const linkKey = (l: GraphLink) => `${l.from}>${l.to}`;

export interface Connection {
  slug: string;
  name: string;
  direction: 'in' | 'out';
  active: boolean;
  relation: 'subordinado' | 'superior' | 'par';
}

/** One row per link touching `slug`, from its point of view. */
export function connectionsOf(slug: string, agents: AgentSummary[], links: GraphLink[]): Connection[] {
  const name = (s: string) => agents.find((a) => a.slug === s)?.name ?? s;
  return links
    .filter((l) => l.from === slug || l.to === slug)
    .map((l) => {
      const out = l.from === slug;
      const other = out ? l.to : l.from;
      return {
        slug: other,
        name: name(other),
        direction: out ? 'out' : 'in',
        active: l.active,
        relation: l.kind === 'peer' ? 'par' : out ? 'subordinado' : 'superior',
      };
    });
}

export interface Point {
  x: number;
  y: number;
}

export interface GraphLayout {
  pos: Record<string, Point>;
  width: number;
  height: number;
  /** Hex height of the nodes. */
  node: number;
  dense: boolean;
}

/** Past this many agents the nodes shrink and the grids narrow. */
export const DENSE_AFTER = 12;
const TOP = 80;
const BOTTOM = 130;

/**
 * A top-down tree measured in units (one unit = one column). A leaf is one
 * unit wide and a parent as wide as its children. A parent whose children are
 * all leaves and more than COLS packs them into a COLS-wide grid below it, so a
 * big team grows downward instead of sideways; the last row is centred.
 */
export function layoutGraph(agents: AgentSummary[]): GraphLayout {
  const dense = agents.length > DENSE_AFTER;
  const ROW = dense ? 150 : 190;
  const SUB = dense ? 118 : 150;
  const STEP = dense ? 138 : 190;
  const COLS = dense ? 2 : 3;

  const slugs = new Set(agents.map((a) => a.slug));
  const kids = new Map<string, AgentSummary[]>();
  const roots: AgentSummary[] = [];
  for (const a of agents) {
    if (a.parentSlug && a.parentSlug !== a.slug && slugs.has(a.parentSlug)) {
      kids.set(a.parentSlug, [...(kids.get(a.parentSlug) ?? []), a]);
    } else roots.push(a);
  }
  const childrenOf = (a: AgentSummary) => kids.get(a.slug) ?? [];
  const isLeaf = (a: AgentSummary) => childrenOf(a).length === 0;
  const packed = (a: AgentSummary) => {
    const ch = childrenOf(a);
    return ch.length > COLS && ch.every(isLeaf);
  };

  const width = new Map<string, number>();
  const measure = (a: AgentSummary): number => {
    const ch = childrenOf(a);
    const w = ch.length === 0 ? 1 : packed(a) ? COLS : ch.reduce((sum, c) => sum + measure(c), 0);
    width.set(a.slug, w);
    return w;
  };
  roots.forEach(measure);

  const pos: Record<string, Point> = {};
  let maxY = TOP;
  const place = (a: AgentSummary, u0: number, y: number) => {
    pos[a.slug] = { x: (u0 + width.get(a.slug)! / 2) * STEP, y };
    maxY = Math.max(maxY, y);
    const ch = childrenOf(a);
    if (packed(a)) {
      ch.forEach((c, i) => {
        const row = Math.floor(i / COLS);
        const inRow = Math.min(COLS, ch.length - row * COLS);
        const offset = (COLS - inRow) / 2;
        pos[c.slug] = { x: (u0 + offset + (i % COLS) + 0.5) * STEP, y: y + ROW + row * SUB };
        maxY = Math.max(maxY, pos[c.slug].y);
      });
      return;
    }
    let u = u0;
    for (const c of ch) {
      place(c, u, y + ROW);
      u += width.get(c.slug)!;
    }
  };
  let u = 0;
  for (const r of roots) {
    place(r, u, TOP);
    u += width.get(r.slug)!;
  }

  return { pos, width: Math.max(1, u) * STEP, height: maxY + BOTTOM, node: dense ? 60 : 80, dense };
}

/** SVG path between two node centres: a vertical S-curve, or a bow below for nodes on the same row. */
export function linkPath(a: Point, b: Point): string {
  if (Math.abs(a.y - b.y) < 1) return `M${a.x} ${a.y} Q${(a.x + b.x) / 2} ${a.y + 60} ${b.x} ${b.y}`;
  const my = (a.y + b.y) / 2;
  return `M${a.x} ${a.y} C${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y}`;
}

export interface View {
  x: number;
  y: number;
  k: number;
}

/** Scale and offset that fit the whole layout inside `availW × h`, never above 100%. */
export function fitView(layout: Pick<GraphLayout, 'width' | 'height'>, availW: number, h: number): View {
  const k = Math.max(0.35, Math.min(1, (availW - 40) / layout.width, (h - 20) / layout.height));
  return { k, x: (availW - layout.width * k) / 2, y: Math.max(0, (h - layout.height * k) / 2) };
}

/** Zooms by `factor` keeping the point (cx, cy) of the canvas still. */
export function zoomAt(v: View, factor: number, cx: number, cy: number): View {
  const k = Math.max(0.3, Math.min(2, v.k * factor));
  const r = k / v.k;
  return { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
}
