// Client for the Agent Hub ingest API. Reporting is best-effort by design: the
// hub being down must never stop a task that is already paying for tokens.

export type EventType = 'stage' | 'tool_call' | 'tool_result' | 'model_call' | 'message' | 'log' | 'error' | 'state';

export interface HubEvent {
  type: EventType;
  level?: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  payload?: unknown;
  ts?: number;
}

export interface HubRun {
  externalId: string;
  title?: string;
  status?: 'running' | 'done' | 'failed' | 'cancelled';
  summary?: string;
  reopen?: boolean;
  addUsage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
}

export type DesiredState = 'online' | 'paused' | 'off';

export interface HubControl {
  desiredState: DesiredState;
  cancelExternalIds: string[];
}

export interface Hub {
  send(run: HubRun, events: HubEvent[]): Promise<void>;
  control(): Promise<HubControl>;
}

/** Same cap as the hub's ingest validation. */
export const MAX_BATCH = 100;
const TIMEOUT_MS = 5_000;

export class HttpHub implements Hub {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly log: (msg: string) => void = console.warn,
  ) {}

  async send(run: HubRun, events: HubEvent[]): Promise<void> {
    const batches = events.length ? chunk(events, MAX_BATCH) : [[]];
    for (const [i, batch] of batches.entries()) {
      // Status and usage ride on the last batch only, so a split batch cannot
      // close the run before its last events land, or count usage twice.
      const body = { run: i === batches.length - 1 ? run : { externalId: run.externalId, title: run.title }, events: batch };
      try {
        const res = await fetch(`${this.url}/ingest/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) this.log(`[hub] ingest respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`);
      } catch (err) {
        this.log(`[hub] ingest falhou: ${(err as Error).message}`);
      }
    }
  }

  /** Fails open: an unreachable hub reads as "online", never as a reason to stop. */
  async control(): Promise<HubControl> {
    try {
      const res = await fetch(`${this.url}/ingest/control`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as HubControl;
    } catch (err) {
      this.log(`[hub] control indisponivel, seguindo como online: ${(err as Error).message}`);
      return { desiredState: 'online', cancelExternalIds: [] };
    }
  }
}

/**
 * One client per team agent, by hub slug: each run is reported, and each
 * start/pause/off read, as the agent it belongs to. An agent without a token
 * (not connected yet) reports nowhere and reads as online.
 */
export type HubDirectory = (slug: string) => Hub;

export function hubDirectory(url: string, tokens: Record<string, string>, log: (msg: string) => void): HubDirectory {
  const clients = new Map<string, Hub>();
  return (slug) => {
    let hub = clients.get(slug);
    if (!hub) {
      hub = tokens[slug] ? new HttpHub(url, tokens[slug], log) : new NullHub();
      clients.set(slug, hub);
    }
    return hub;
  };
}

/** For runs without a hub (tests, `--no-hub`). */
export class NullHub implements Hub {
  async send(): Promise<void> {}
  async control(): Promise<HubControl> {
    return { desiredState: 'online', cancelExternalIds: [] };
  }
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
