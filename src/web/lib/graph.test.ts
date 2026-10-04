import { describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../shared/types';
import { connectionsOf, deriveLinks, fitView, layoutGraph, zoomAt } from './graph';

const agent = (slug: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
  id: slug,
  slug,
  name: slug.toUpperCase(),
  kind: 'runtime',
  project: '',
  segmentId: null,
  parentSlug: null,
  icon: null,
  description: '',
  controllable: true,
  desiredState: 'online',
  status: 'online',
  paused: false,
  lastSeenAt: null,
  activeRun: null,
  lastEvent: null,
  today: { runs: 0, failures: 0, costUsd: 0 },
  asOf: 0,
  ...over,
});

describe('deriveLinks', () => {
  const NOW = 1_000_000;
  const talk = (from: string, to: string, ago: number) => ({ from, to, lastAt: NOW - ago, count: 1 });

  it('draws the hierarchy, ignoring parents outside the group, at rest when nobody talked', () => {
    const links = deriveLinks([agent('lead'), agent('a', { parentSlug: 'lead' }), agent('c', { parentSlug: 'elsewhere' })], [], NOW);
    expect(links).toEqual([{ from: 'lead', to: 'a', kind: 'hierarchy', active: false }]);
  });

  it('lights a link while its last message is recent, pointing from whoever sent it', () => {
    const agents = [agent('lead'), agent('a', { parentSlug: 'lead' }), agent('b', { parentSlug: 'lead' })];
    const links = deriveLinks(agents, [talk('lead', 'a', 120_000), talk('a', 'lead', 5_000), talk('lead', 'b', 90_000)], NOW);
    expect(links).toEqual([
      { from: 'a', to: 'lead', kind: 'hierarchy', active: true },
      { from: 'lead', to: 'b', kind: 'hierarchy', active: false },
    ]);
  });

  it('turns talk between agents without a hierarchy into peer links, and skips agents outside the group', () => {
    const agents = [agent('a'), agent('b')];
    const links = deriveLinks(agents, [talk('b', 'a', 1_000), talk('a', 'zz', 1_000)], NOW);
    expect(links).toEqual([{ from: 'b', to: 'a', kind: 'peer', active: true }]);
  });

  it('describes the links of one agent from its side, by hierarchy and not by who spoke last', () => {
    const agents = [agent('lead'), agent('a', { parentSlug: 'lead' })];
    const links = deriveLinks(agents, [talk('a', 'lead', 1_000)], NOW);
    expect(connectionsOf('lead', agents, links)).toEqual([{ slug: 'a', name: 'A', direction: 'in', active: true, relation: 'subordinado' }]);
    expect(connectionsOf('a', agents, links)).toEqual([{ slug: 'lead', name: 'LEAD', direction: 'out', active: true, relation: 'superior' }]);
  });
});

describe('layoutGraph', () => {
  it('centres a parent over its children, one row down', () => {
    const { pos, width, dense } = layoutGraph([agent('lead'), agent('a', { parentSlug: 'lead' }), agent('b', { parentSlug: 'lead' })]);
    expect(dense).toBe(false);
    expect(width).toBe(2 * 190);
    expect(pos.lead).toEqual({ x: 190, y: 80 });
    expect(pos.a).toEqual({ x: 95, y: 270 });
    expect(pos.b).toEqual({ x: 285, y: 270 });
  });

  it('packs many leaf children into a grid below the parent, centring the last row', () => {
    const kids = ['a', 'b', 'c', 'd'].map((s) => agent(s, { parentSlug: 'lead' }));
    const { pos, width } = layoutGraph([agent('lead'), ...kids]);
    expect(width).toBe(3 * 190);
    expect([pos.a, pos.b, pos.c].map((p) => p.y)).toEqual([270, 270, 270]);
    expect(pos.d).toEqual({ x: 1.5 * 190, y: 270 + 150 });
  });

  it('goes dense past twelve agents, with two columns', () => {
    const kids = Array.from({ length: 13 }, (_, i) => agent(`k${i}`, { parentSlug: 'lead' }));
    const { node, width, dense } = layoutGraph([agent('lead'), ...kids]);
    expect(dense).toBe(true);
    expect(node).toBe(60);
    expect(width).toBe(2 * 138);
  });

  it('packs agents without any hierarchy into a honeycomb beside the trees', () => {
    const { pos, width } = layoutGraph([
      agent('lead'),
      agent('sub', { parentSlug: 'lead' }),
      ...['a', 'b', 'c', 'd'].map((s) => agent(s)),
    ]);
    // The tree keeps its column; the comb starts past it.
    expect(pos.lead.x).toBe(95);
    expect(Math.min(pos.a.x, pos.c.x)).toBeGreaterThan(190);
    // Two rows of two, the second shifted half a cell.
    expect(pos.a.y).toBe(pos.b.y);
    expect(pos.c.y).toBeGreaterThan(pos.a.y);
    expect(pos.c.x - pos.a.x).toBeCloseTo((pos.b.x - pos.a.x) / 2);
    expect(width).toBeGreaterThan(pos.d.x);
  });

  it('lays a fleet with no hierarchy at all out as one honeycomb', () => {
    const { pos } = layoutGraph(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((s) => agent(s)));
    const rows = new Set(Object.values(pos).map((p) => p.y));
    expect(rows.size).toBe(3);
  });
});

describe('view', () => {
  it('fits the layout without going past 100%', () => {
    expect(fitView({ width: 400, height: 300 }, 1000, 800)).toEqual({ k: 1, x: 300, y: 250 });
    expect(fitView({ width: 2000, height: 300 }, 1040, 800).k).toBe(0.5);
  });

  it('zooms around the pointer and clamps the scale', () => {
    expect(zoomAt({ x: 0, y: 0, k: 1 }, 2, 100, 100)).toEqual({ k: 2, x: -100, y: -100 });
    expect(zoomAt({ x: 0, y: 0, k: 1.9 }, 2, 0, 0).k).toBe(2);
  });
});
