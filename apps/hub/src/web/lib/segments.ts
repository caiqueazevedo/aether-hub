import { NO_SEGMENT, type AgentSummary, type Segment } from '../../shared/types';

export interface SegmentStats {
  total: number;
  working: number;
  online: number;
  offline: number;
  today: { runs: number; failures: number; costUsd: number };
  /** The most recent thing a working agent reported, for the "fazendo agora" line. */
  doingNow: { agent: string; message: string } | null;
}

export function summarizeSegment(agents: AgentSummary[]): SegmentStats {
  const working = agents.filter((a) => a.status === 'working');
  const latest = working
    .filter((a) => a.lastEvent)
    .sort((a, b) => b.lastEvent!.ts - a.lastEvent!.ts)[0];
  return {
    total: agents.length,
    working: working.length,
    online: agents.filter((a) => a.status === 'online').length,
    offline: agents.filter((a) => a.status === 'offline').length,
    today: {
      runs: agents.reduce((n, a) => n + a.today.runs, 0),
      failures: agents.reduce((n, a) => n + a.today.failures, 0),
      costUsd: agents.reduce((n, a) => n + a.today.costUsd, 0),
    },
    doingNow: latest ? { agent: latest.name, message: latest.lastEvent!.message } : null,
  };
}

export interface SegmentGroup {
  /** null = the "Sem segmento" pseudo-segment. */
  segment: Segment | null;
  slug: string;
  agents: AgentSummary[];
}

/**
 * One group per segment, in the server's order, then "Sem segmento" — only
 * when some agent has none, so a tidy fleet shows no empty leftovers card. An
 * agent pointing at a segment that no longer exists counts as unassigned.
 */
export function groupBySegment(segments: Segment[], agents: AgentSummary[]): SegmentGroup[] {
  const known = new Set(segments.map((s) => s.id));
  const groups: SegmentGroup[] = segments.map((segment) => ({
    segment,
    slug: segment.slug,
    agents: agents.filter((a) => a.segmentId === segment.id),
  }));
  const loose = agents.filter((a) => !a.segmentId || !known.has(a.segmentId));
  if (loose.length) groups.push({ segment: null, slug: NO_SEGMENT, agents: loose });
  return groups;
}

/** The agents of the segment in the URL; `sem-segmento` resolves to the unassigned ones. */
export function agentsOfSegment(slug: string, segments: Segment[], agents: AgentSummary[]): AgentSummary[] {
  return groupBySegment(segments, agents).find((g) => g.slug === slug)?.agents ?? [];
}
