import type {
  AgentEvent,
  AgentIcon,
  AgentTalk,
  AgentSummary,
  AuditOptions,
  AuditOverview,
  AuditReport,
  AuditRun,
  AuditRunDetail,
  AuditSite,
  BacklogRequest,
  BoardTask,
  ChatAgentPlan,
  ChatAttachment,
  ChatMessage,
  ChatCardAction,
  ChatCardDraft,
  ChatCardState,
  ChatDecision,
  ChatDecisionPanel,
  ChatIssue,
  ChatIssueAttachment,
  NewChatIssueInput,
  ChatRoom,
  DesignUpload,
  DesiredState,
  FleetService,
  Presence,
  NightSummary,
  OpsView,
  Portfolio,
  RequestDetail,
  SalesConversationDetail,
  SalesConversationSummary,
  RequestMessage,
  Run,
  Segment,
  SegmentIcon,
} from '../../shared/types';

import type { AgentProfile, AgentProfileUpdate, AgentProfileUpload } from '../../shared/agent-profile';

const profilePath = (slug: string) => '/api/agents/' + encodeURIComponent(slug) + '/profile';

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
  agentProfile: (slug: string, signal?: AbortSignal) =>
    request<{ profile: AgentProfile }>(profilePath(slug), { signal }).then(r => r.profile),
  updateAgentProfile: (slug: string, patch: AgentProfileUpdate) =>
    request<{ profile: AgentProfile }>(profilePath(slug), { method: 'PATCH', body: JSON.stringify(patch) }).then(r => r.profile),
  uploadAgentProfileMedia: async (slug: string, file: File, options: AgentProfileUpload): Promise<AgentProfile> => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('kind', options.kind);
    if (options.state) form.append('state', options.state);
    if (options.durationSeconds !== undefined) form.append('durationSeconds', String(options.durationSeconds));
    const res = await fetch(profilePath(slug) + '/media', { method: 'POST', body: form, credentials: 'same-origin' });
    const body = (await res.json().catch(() => null)) as { profile?: AgentProfile; error?: string } | null;
    if (!res.ok || !body?.profile) throw new ApiError(res.status, body?.error ?? 'Não foi possível anexar ao perfil.');
    return body.profile;
  },
  deleteAgentProfileMedia: (slug: string, id: string) =>
    request<{ profile: AgentProfile }>(profilePath(slug) + '/media/' + encodeURIComponent(id), { method: 'DELETE' }).then(r => r.profile),
  agents: () => request<{ agents: AgentSummary[] }>('/api/agents').then((r) => r.agents),
  agent: (slug: string) => request<{ agent: AgentSummary }>(`/api/agents/${slug}`).then((r) => r.agent),
  setState: (slug: string, state: DesiredState) =>
    request<{ agent: AgentSummary }>(`/api/agents/${slug}/state`, { method: 'POST', body: JSON.stringify({ state }) }).then((r) => r.agent),
  runs: (slug: string, date: string) => request<{ runs: Run[] }>(`/api/agents/${slug}/runs?date=${date}`).then((r) => r.runs),
  days: (slug: string, month: string) =>
    request<{ days: Record<string, { runs: number; failures: number }> }>(`/api/agents/${slug}/days?month=${month}`).then((r) => r.days),
  events: (runId: string, after = 0) =>
    request<{ events: AgentEvent[]; hasMore: boolean }>(`/api/runs/${runId}/events?after=${after}`),
  talk: () => request<{ talk: AgentTalk[] }>('/api/links').then((r) => r.talk),
  segments: () => request<{ segments: Segment[] }>('/api/segments').then((r) => r.segments),
  createSegment: (input: { name: string; description: string; icon: SegmentIcon }) =>
    request<{ segment: Segment }>('/api/segments', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.segment),
  updateSegment: (slug: string, input: { name?: string; description?: string; icon?: SegmentIcon }) =>
    request<{ segment: Segment }>(`/api/segments/${slug}`, { method: 'PATCH', body: JSON.stringify(input) }).then((r) => r.segment),
  deleteSegment: (slug: string) => request<{ released: number }>(`/api/segments/${slug}`, { method: 'DELETE' }),
  /** `null` releases the agent to "Sem segmento". */
  moveAgent: (agentSlug: string, segmentSlug: string | null) =>
    request<{ agent: AgentSummary }>(`/api/agents/${agentSlug}`, { method: 'PATCH', body: JSON.stringify({ segment: segmentSlug }) }).then((r) => r.agent),
  /** `null` makes the agent a top of its segment. */
  setParent: (agentSlug: string, parentSlug: string | null) =>
    request<{ agent: AgentSummary }>(`/api/agents/${agentSlug}`, { method: 'PATCH', body: JSON.stringify({ parent: parentSlug }) }).then((r) => r.agent),
  /** `null` goes back to the kind's icon. */
  setIcon: (agentSlug: string, icon: AgentIcon | null) =>
    request<{ agent: AgentSummary }>(`/api/agents/${agentSlug}`, { method: 'PATCH', body: JSON.stringify({ icon }) }).then((r) => r.agent),
  requests: () => request<{ requests: BacklogRequest[] }>('/api/requests').then((r) => r.requests),
  request: (id: string) => request<RequestDetail>(`/api/requests/${id}`),
  createRequest: (input: { project: string; title: string; brief: string; priority: number; design: string[]; designViewports: string[] }) =>
    request<{ request: BacklogRequest }>('/api/requests', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.request),
  /** Files, or a picked folder with each file's path inside it; one upload becomes one design reference. */
  uploadDesign: async (files: File[], paths: string[] = []): Promise<DesignUpload> => {
    const form = new FormData();
    files.forEach((file, i) => {
      form.append('files', file);
      form.append('paths', paths[i] ?? '');
    });
    // Not through `request`: the browser sets the multipart boundary itself.
    const res = await fetch('/api/designs', { method: 'POST', body: form, credentials: 'same-origin' });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
    }
    return res.json() as Promise<DesignUpload>;
  },
  answer: (id: string, text: string) =>
    request<{ request: BacklogRequest; message: RequestMessage }>(`/api/requests/${id}/answer`, { method: 'POST', body: JSON.stringify({ text }) }),
  cancelRequest: (id: string) => request<{ request: BacklogRequest }>(`/api/requests/${id}/cancel`, { method: 'POST' }).then((r) => r.request),
  tasks: () => request<{ tasks: BoardTask[] }>('/api/tasks').then((r) => r.tasks),
  patchTask: (id: string, patch: { priority?: number; status?: 'backlog' }) =>
    request<{ task: BoardTask }>(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.task),
  portfolio: () => request<{ portfolio: Portfolio }>('/api/cockpit/portfolio').then((r) => r.portfolio),
  ops: (source: string) => request<{ ops: OpsView }>(`/api/cockpit/ops/${source}`).then((r) => r.ops),
  nightSummary: (source: string, since?: number) =>
    request<{ summary: NightSummary }>(`/api/cockpit/ops/${source}/resumo${since == null ? '' : `?since=${since}`}`).then((r) => r.summary),
  services: () => request<{ services: FleetService[] }>('/api/services').then((r) => r.services),
  serviceAction: (agentSlug: string, name: string, action: 'start' | 'stop' | 'restart') =>
    request<{ service: FleetService }>(`/api/services/${agentSlug}/${name}/${action}`, { method: 'POST' }).then((r) => r.service),
  chatDecisions: (roomId?: string, signal?: AbortSignal) => request<ChatDecisionPanel>(
    '/api/chat/decisions' + (roomId ? '?roomId=' + encodeURIComponent(roomId) : ''), { signal },
  ),
  answerChatDecision: (id: string, selection: number[], roomId?: string) =>
    request<{ decision: ChatDecision; message?: ChatMessage }>('/api/chat/decisions/' + encodeURIComponent(id) + '/answer', {
      method: 'POST', body: JSON.stringify({ selection, roomId }),
    }),
  issueProjects: () => request<{ projects: { id: string; name: string }[] }>('/api/chat/issues/projects').then((r) => r.projects),
  chatIssue: (id: number, roomId?: string, signal?: AbortSignal) => request<{ issue: ChatIssue }>(
    '/api/chat/issues/' + id + (roomId ? '?roomId=' + encodeURIComponent(roomId) : ''), { signal },
  ).then((r) => r.issue),
  createChatIssue: (input: NewChatIssueInput, roomId?: string) => request<{ issue: ChatIssue }>('/api/chat/issues', {
    method: 'POST', body: JSON.stringify({ ...input, roomId }),
  }).then((r) => r.issue),
  uploadIssueFile: async (id: number, file: File, roomId?: string): Promise<ChatIssueAttachment> => {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch('/api/chat/issues/' + id + '/files' + (roomId ? '?roomId=' + encodeURIComponent(roomId) : ''), {
      method: 'POST', credentials: 'same-origin', body: form,
    });
    const result = (await res.json().catch(() => null)) as { attachment?: ChatIssueAttachment; error?: string } | null;
    if (!res.ok || !result?.attachment) throw new ApiError(res.status, result?.error ?? 'Não foi possível anexar o arquivo.');
    return result.attachment;
  },
  chatPlans: (roomId?: string, signal?: AbortSignal) =>
    request<{ plans: ChatAgentPlan[] }>(
      '/api/chat/plans' + (roomId ? '?roomId=' + encodeURIComponent(roomId) : ''), { signal },
    ).then((r) => r.plans),
  chatRooms: () => request<{ rooms: ChatRoom[] }>('/api/chat/rooms').then((r) => r.rooms),
  createChatRoom: (title: string, agents: string[]) => request<{ room: ChatRoom }>('/api/chat/rooms', {
    method: 'POST', body: JSON.stringify({ title, agents }),
  }).then((r) => r.room),
  renameChatRoom: (id: string, title: string) => request<{ room: ChatRoom }>(`/api/chat/rooms/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ title }),
  }).then((r) => r.room),
  chat: (query: { roomId?: string; before?: number; after?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return request<{ messages: ChatMessage[]; hasMore: boolean }>(`/api/chat/messages?${qs}`);
  },
  sendChat: (text: string, replyTo?: number, attachments: string[] = [], roomId?: string, card?: ChatCardDraft) =>
    request<{ message: ChatMessage }>('/api/chat/messages', { method: 'POST', body: JSON.stringify({ text, replyTo, attachments, roomId, card }) }).then((r) => r.message),
  chatCardState: (id: number, roomId?: string, action?: ChatCardAction) =>
    request<{ state: ChatCardState }>(
      '/api/chat/messages/' + id + '/card' + (roomId ? '?roomId=' + encodeURIComponent(roomId) : ''),
      action ? { method: 'PATCH', body: JSON.stringify(action) } : undefined,
    ).then((r) => r.state),
  uploadChatFile: async (file: File, roomId?: string): Promise<ChatAttachment> => {
    const form = new FormData();
    form.append('file', file, file.name);
    // Not through `request`: the browser sets the multipart boundary itself.
    const res = await fetch(roomId ? '/api/chat/uploads?roomId=' + encodeURIComponent(roomId) : '/api/chat/uploads', { method: 'POST', body: form, credentials: 'same-origin' });
    const body = (await res.json().catch(() => null)) as { attachment?: ChatAttachment; error?: string } | null;
    if (!res.ok || !body?.attachment) throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
    return body.attachment;
  },
  presence: () => request<Presence>('/api/presence'),
  connectAgent: (input: { slug: string; name: string; description: string }) =>
    request<{ agent: AgentSummary; token: string }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify({ ...input, kind: 'runtime', controllable: false, icon: 'bot' }),
    }),
  /** Archives the agent: its token stops working and it leaves the lists; its history stays. */
  removeAgent: (slug: string) => request<{ removed: { slug: string; archivedAt: number } }>(`/api/agents/${slug}`, { method: 'DELETE' }).then((r) => r.removed),
  rotateToken: (slug: string) => request<{ token: string }>(`/api/agents/${slug}/token`, { method: 'POST' }).then((r) => r.token),
  salesConversations: (filter: 'all' | 'waiting', q: string) => {
    const params = new URLSearchParams();
    if (filter === 'waiting') params.set('filter', 'waiting');
    if (q.trim()) params.set('q', q.trim());
    const qs = params.toString();
    return request<{ conversations: SalesConversationSummary[] }>(`/api/site-sales/conversations${qs ? `?${qs}` : ''}`).then((r) => r.conversations);
  },
  salesConversation: (id: string) => request<SalesConversationDetail>(`/api/site-sales/conversations/${encodeURIComponent(id)}`),
  pauseSalesBot: (id: string) => request<SalesConversationDetail>(`/api/site-sales/conversations/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeSalesBot: (id: string) => request<SalesConversationDetail>(`/api/site-sales/conversations/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  audits: () => request<AuditOverview>('/api/audits'),
  createAuditSite: (input: { name: string; url: string; startCommand: string | null; cwd: string | null; options: AuditOptions }) =>
    request<{ site: AuditSite }>('/api/audits/sites', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.site),
  updateAuditSite: (slug: string, input: Partial<{ name: string; url: string; startCommand: string | null; cwd: string | null; options: AuditOptions }>) =>
    request<{ site: AuditSite }>(`/api/audits/sites/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(input) }).then((r) => r.site),
  deleteAuditSite: (slug: string) => request<{ deleted: string }>(`/api/audits/sites/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  siteRuns: (slug: string) => request<{ runs: AuditRun[] }>(`/api/audits/sites/${encodeURIComponent(slug)}/runs`).then((r) => r.runs),
  queueAudit: (slug: string, options?: AuditOptions) =>
    request<{ run: AuditRun }>(`/api/audits/sites/${encodeURIComponent(slug)}/runs`, { method: 'POST', body: JSON.stringify(options ? { options } : {}) }).then((r) => r.run),
  auditRun: (id: string) => request<AuditRunDetail>(`/api/audits/runs/${encodeURIComponent(id)}`),
  cancelAudit: (id: string) => request<{ run: AuditRun }>(`/api/audits/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).then((r) => r.run),
  deleteAuditRun: (id: string) => request<{ deleted: string }>(`/api/audits/runs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importAudit: (report: AuditReport, site?: string) =>
    request<{ run: AuditRun; site: AuditSite }>('/api/audits/import', { method: 'POST', body: JSON.stringify({ report, site }) }),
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
