import type { AgentKind, AgentStatus, DesiredState } from '../shared/types';

export interface StatusInput {
  kind: AgentKind;
  desiredState: DesiredState;
  hasRunningRun: boolean;
  heartbeatTtlS: number | null;
  lastSeenAt: number | null;
}

/**
 * The status shown on the dashboard. Derived on every read instead of stored,
 * so a crashed agent can never leave a stale "online" behind.
 */
export function deriveStatus(input: StatusInput, now = Date.now()): AgentStatus {
  if (input.desiredState === 'off') return 'offline';
  if (input.hasRunningRun) return 'working';
  if (input.heartbeatTtlS !== null) {
    const fresh = input.lastSeenAt !== null && now - input.lastSeenAt <= input.heartbeatTtlS * 1000;
    return fresh ? 'online' : 'offline';
  }
  // A Claude Code subagent only exists while it runs; idle means gone.
  return input.kind === 'claude-code' ? 'offline' : 'online';
}
