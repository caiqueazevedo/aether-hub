import type { AgentEvent, AgentSummary, DesiredState, Run, Segment, SegmentIcon } from '../../shared/types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    credentials: 'same-origin',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  agents: () => request<{ agents: AgentSummary[] }>('/api/agents').then((r) => r.agents),
  agent: (slug: string) => request<{ agent: AgentSummary }>(`/api/agents/${slug}`).then((r) => r.agent),
  setState: (slug: string, state: DesiredState) =>
    request<{ agent: AgentSummary }>(`/api/agents/${slug}/state`, { method: 'POST', body: JSON.stringify({ state }) }).then((r) => r.agent),
  runs: (slug: string, date: string) => request<{ runs: Run[] }>(`/api/agents/${slug}/runs?date=${date}`).then((r) => r.runs),
  days: (slug: string, month: string) =>
    request<{ days: Record<string, { runs: number; failures: number }> }>(`/api/agents/${slug}/days?month=${month}`).then((r) => r.days),
  events: (runId: string, after = 0) =>
    request<{ events: AgentEvent[]; hasMore: boolean }>(`/api/runs/${runId}/events?after=${after}`),
  segments: () => request<{ segments: Segment[] }>('/api/segments').then((r) => r.segments),
  createSegment: (input: { name: string; description: string; icon: SegmentIcon }) =>
    request<{ segment: Segment }>('/api/segments', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.segment),
  updateSegment: (slug: string, input: { name?: string; description?: string; icon?: SegmentIcon }) =>
    request<{ segment: Segment }>(`/api/segments/${slug}`, { method: 'PATCH', body: JSON.stringify(input) }).then((r) => r.segment),
  deleteSegment: (slug: string) => request<{ released: number }>(`/api/segments/${slug}`, { method: 'DELETE' }),
  /** `null` releases the agent to "Sem segmento". */
  moveAgent: (agentSlug: string, segmentSlug: string | null) =>
    request<{ agent: AgentSummary }>(`/api/agents/${agentSlug}`, { method: 'PATCH', body: JSON.stringify({ segment: segmentSlug }) }).then((r) => r.agent),
  search: (slug: string, date: string, q: string) =>
    request<{ events: AgentEvent[] }>(`/api/agents/${slug}/search?date=${date}&q=${encodeURIComponent(q)}`).then((r) => r.events),
};

/** Reads every page of a run's events; runs are bounded, so this stays small. */
export async function allEvents(runId: string): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  let after = 0;
  for (;;) {
    const page = await api.events(runId, after);
    out.push(...page.events);
    if (!page.hasMore || page.events.length === 0) return out;
    after = page.events[page.events.length - 1].id;
  }
}
