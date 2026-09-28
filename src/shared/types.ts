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

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  kind: AgentKind;
  project: string;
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
  | { kind: 'events'; agentSlug: string; run: Run; events: AgentEvent[] };
