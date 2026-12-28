/** Activity is a temporary report by the agent, not a synonym for connectivity. */
export const AGENT_ACTIVITY_STATES = ['idle', 'working', 'thinking', 'typing', 'waiting', 'milestone'] as const;
export type AgentActivityState = (typeof AGENT_ACTIVITY_STATES)[number];

export interface AgentProfileMedia {
  id: string;
  url: string;
  name: string;
  type: string;
  size: number;
  durationSeconds?: number;
}
export interface AgentProfile {
  slug: string;
  name: string;
  role: string;
  primaryPhotoId: string | null;
  photos: AgentProfileMedia[];
  clips: Partial<Record<AgentActivityState, AgentProfileMedia>>;
  activity: {
    state: AgentActivityState;
    expiresAt: number;
    source?: 'reported' | 'decision';
    live?: boolean;
  } | null;
}
export interface AgentProfileUpdate {
  name?: string;
  role?: string;
  primaryPhotoId?: string | null;
}
export interface AgentProfileUpload {
  kind: 'photo' | 'clip';
  state?: AgentActivityState;
  durationSeconds?: number;
}
