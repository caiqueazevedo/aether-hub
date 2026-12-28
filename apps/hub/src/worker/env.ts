import type { TaskStatus } from '../shared/types';
import type { FleetRoom } from './fleet-room';

export interface Bindings {
  DB: D1Database;
  FLEET_ROOM: DurableObjectNamespace<FleetRoom>;
  ENVIRONMENT: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Slug of the segment whose agents may read and write the backlog. */
  TEAM_SEGMENT: string;
  /** Design files attached to requests: `uploads/<id>/<relative path>`. */
  DESIGNS: R2Bucket;
  /** The site-sales pilot's database (leads, WhatsApp conversations, payments); schema owned by that repo. */
  SITE_SALES: D1Database;
  /** Base address of the site-sales admin, for what the hub does not do itself (replying). */
  SITE_SALES_URL: string;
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
  parent_slug: string | null;
  icon: string | null;
  /** Set when the agent was removed; the row stays for its history. */
  archived_at?: number | null;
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

export interface RequestRow {
  id: string;
  project: string;
  title: string;
  brief: string;
  priority: number;
  status: 'new' | 'refining' | 'needs_input' | 'refined' | 'failed' | 'cancelled';
  question: string | null;
  failure: string | null;
  /** JSON arrays (migration 0006). */
  design: string;
  design_viewports: string;
  created_at: number;
  updated_at: number;
}

export interface RequestMessageRow {
  id: number;
  request_id: string;
  author: 'owner' | 'tasks' | 'tech-lead' | 'system';
  kind: 'question' | 'answer' | 'note';
  text: string;
  at: number;
}

export interface TaskRow {
  id: string;
  request_id: string | null;
  project: string;
  title: string;
  brief: string;
  complexity: number | null;
  areas: string;
  criteria: string;
  parent: string | null;
  source: string | null;
  priority: number;
  status: TaskStatus;
  branch: string | null;
  pr: string | null;
  cost_usd: number;
  blocked_reason: string | null;
  design: string;
  design_viewports: string;
  created_at: number;
  updated_at: number;
}

export interface HubEnv {
  Bindings: Bindings;
  Variables: { userEmail: string; agent: AgentRow; collector: CollectorRow };
}
