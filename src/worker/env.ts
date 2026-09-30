import type { FleetRoom } from './fleet-room';

export interface Bindings {
  DB: D1Database;
  FLEET_ROOM: DurableObjectNamespace<FleetRoom>;
  ENVIRONMENT: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
}

export interface AgentRow {
  id: string;
  slug: string;
  name: string;
  kind: 'runtime' | 'claude-code';
  project: string;
  description: string;
  controllable: number;
  desired_state: 'online' | 'paused' | 'off';
  heartbeat_ttl_s: number | null;
  last_seen_at: number | null;
  token_hash: string;
  segment_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface CollectorRow {
  id: string;
  slug: string;
  project: string;
  token_hash: string;
  segment_id: string | null;
  created_at: number;
}

export interface SegmentRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  created_at: number;
  updated_at: number;
}

export interface RunRow {
  id: string;
  agent_id: string;
  external_id: string;
  title: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  started_at: number;
  ended_at: number | null;
  last_event_at: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  summary: string;
  cancel_requested: number;
}

export interface EventRow {
  id: number;
  run_id: string;
  agent_id: string;
  ts: number;
  type: string;
  level: string;
  message: string;
  payload: string | null;
}

export interface HubEnv {
  Bindings: Bindings;
  Variables: { userEmail: string; agent: AgentRow; collector: CollectorRow };
}
