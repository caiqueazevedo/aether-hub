// Wire types shared by the Worker and the SPA. Timestamps are epoch ms.

export type AgentKind = 'runtime' | 'claude-code';
export type DesiredState = 'online' | 'paused' | 'off';
export type AgentStatus = 'online' | 'working' | 'offline';
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type EventType =
  | 'stage'
  | 'tool_call'
  | 'tool_result'
  | 'model_call'
  | 'message'
  | 'log'
  | 'error'
  | 'state';
export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Run {
  id: string;
  agentId: string;
  externalId: string;
  title: string;
  status: RunStatus;
  startedAt: number;
  endedAt: number | null;
  lastEventAt: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  summary: string;
  cancelRequested: boolean;
}

export interface AgentEvent {
  id: number;
  runId: string;
  agentId: string;
  ts: number;
  type: EventType;
  level: EventLevel;
  message: string;
  payload: unknown;
}

export interface TodayStats {
  runs: number;
  failures: number;
  costUsd: number;
}

/**
 * Where agents are shown. Told apart by icon and name, never by colour: the
 * home screen shows every segment at once, and the identity allows one accent
 * per screen.
 */
export const SEGMENT_ICONS = [
  'folder',
  'gamepad-2',
  'bot',
  'briefcase',
  'code',
  'sparkles',
  'shield',
  'database',
  'rocket',
  'flask-conical',
  'brain',
  'globe',
] as const;

export type SegmentIcon = (typeof SEGMENT_ICONS)[number];

export interface Segment {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: SegmentIcon;
}

/** URL slug of the pseudo-segment holding agents without one. */
export const NO_SEGMENT = 'sem-segmento';

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  kind: AgentKind;
  project: string;
  /** null = "Sem segmento". */
  segmentId: string | null;
  description: string;
  controllable: boolean;
  desiredState: DesiredState;
  status: AgentStatus;
  paused: boolean;
  lastSeenAt: number | null;
  activeRun: Run | null;
  lastEvent: AgentEvent | null;
  today: TodayStats;
  /** When this summary was computed; pushes can arrive out of order, so older ones are dropped. */
  asOf: number;
}

/** What the FleetRoom pushes to every open dashboard. */
export type FleetMessage =
  | { kind: 'agent'; agent: AgentSummary }
  | { kind: 'events'; agentSlug: string; run: Run; events: AgentEvent[] }
  | { kind: 'segments'; segments: Segment[] };
