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
  it('links superior to subordinate, active only while both work, and ignores parents outside the group', () => {
    const links = deriveLinks([
      agent('lead', { status: 'working' }),
      agent('a', { parentSlug: 'lead', status: 'working' }),
      agent('b', { parentSlug: 'lead' }),
      agent('c', { parentSlug: 'elsewhere' }),
    ]);
    expect(links).toEqual([
      { from: 'lead', to: 'a', kind: 'hierarchy', active: true },
      { from: 'lead', to: 'b', kind: 'hierarchy', active: false },
    ]);
  });

  it('describes the links of one agent from its side', () => {
    const agents = [agent('lead'), agent('a', { parentSlug: 'lead' })];
    const links = deriveLinks(agents);
    expect(connectionsOf('lead', agents, links)).toEqual([{ slug: 'a', name: 'A', direction: 'out', active: false, relation: 'subordinado' }]);
    expect(connectionsOf('a', agents, links)).toEqual([{ slug: 'lead', name: 'LEAD', direction: 'in', active: false, relation: 'superior' }]);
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

  it('places agents without a parent side by side as roots', () => {
    const { pos } = layoutGraph([agent('a'), agent('b', { parentSlug: 'b' })]);
    expect(pos.a.y).toBe(pos.b.y);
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
