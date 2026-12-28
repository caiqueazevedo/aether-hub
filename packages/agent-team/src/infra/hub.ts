// Client for the Agent Hub ingest API. Reporting is best-effort by design: the
// hub being down must never stop a task that is already paying for tokens.
// The backlog (TeamHub, at the end) is the exception: it is state, so it throws.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BoardTask } from '../tasks/store.ts';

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

// --- Backlog (/ingest/team) ---------------------------------------------------

export type RequestStatus = 'new' | 'refining' | 'needs_input' | 'refined' | 'failed' | 'cancelled';

export interface BacklogRequest {
  id: string;
  project: string;
  title: string;
  brief: string;
  priority: number;
  status: RequestStatus;
  question: string | null;
  failure: string | null;
  /** What the owner attached for the front-end (links, local paths, `hub:` uploads); absent on an older hub. */
  design?: string[];
  designViewports?: string[];
  createdAt: number;
  updatedAt: number;
}

export type MessageAuthor = 'owner' | 'tasks' | 'tech-lead' | 'system';

export interface RequestMessage {
  id: number;
  author: MessageAuthor;
  kind: 'question' | 'answer' | 'note';
  text: string;
  at: number;
}

export interface RequestDetail {
  request: BacklogRequest;
  messages: RequestMessage[];
  tasks: BoardTask[];
}

export interface RefinedTask {
  title: string;
  brief: string;
  complexity: number;
  areas: string[];
  criteria: string[];
  priority: number;
  /** The part of the request's design this task implements. */
  design: string[];
  designViewports: string[];
}

/** What the hub pushes to the team's socket. */
export type TeamSignal = { kind: 'request'; request: BacklogRequest } | { kind: 'task'; task: BoardTask };

/** The request was cancelled, or someone else holds it: whoever was working on it stops. */
export class RequestClosed extends Error {}

/**
 * The team's side of the hub backlog. Every call throws when the hub does not
 * answer: the backlog is state, not a report.
 */
export interface TeamHub {
  requests(statuses: RequestStatus[]): Promise<BacklogRequest[]>;
  /** null when the request is not waiting anymore (another run took it, or it was cancelled). */
  claim(id: string): Promise<RequestDetail | null>;
  say(id: string, message: { author: Exclude<MessageAuthor, 'owner'>; kind: RequestMessage['kind']; text: string }): Promise<void>;
  ask(id: string, question: string): Promise<void>;
  fail(id: string, reason: string): Promise<void>;
  createTasks(id: string, tasks: RefinedTask[]): Promise<BoardTask[]>;
  tasks(): Promise<BoardTask[]>;
  createTask(task: Record<string, unknown>): Promise<BoardTask>;
  patchTask(id: string, patch: Record<string, unknown>): Promise<BoardTask>;
  /**
   * Brings an uploaded design (`hub:uploads/<id>/<file>`, or `hub:uploads/<id>/`
   * for a folder) under `dir` and returns its local path. Uploads never change,
   * so one already there is not fetched again.
   */
  downloadDesign(ref: string, dir: string): Promise<string>;
  /** Keeps a socket open, reconnecting; `onOpen` runs on every (re)connect, when missed pushes must be re-read. */
  subscribe(handlers: { onSignal(signal: TeamSignal): void; onOpen(): void; onClose?(): void }): () => void;
}

const BACKLOG_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;
const PING_MS = 25_000;

export class HttpTeamHub implements TeamHub {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly log: (msg: string) => void = console.warn,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(`${this.url}/ingest/team${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(BACKLOG_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (res.status === 409) throw new RequestClosed(data.error ?? 'pedido fechado');
    if (!res.ok) throw new Error(`hub ${method} ${path}: ${res.status} ${data.error ?? ''}`.trim());
    return { status: res.status, data };
  }

  async requests(statuses: RequestStatus[]) {
    return (await this.call<{ requests: BacklogRequest[] }>('GET', `/requests?status=${statuses.join(',')}`)).data.requests;
  }

  async claim(id: string) {
    try {
      return (await this.call<RequestDetail>('POST', `/requests/${id}/claim`)).data;
    } catch (err) {
      if (err instanceof RequestClosed) return null;
      throw err;
    }
  }

  async say(id: string, message: Parameters<TeamHub['say']>[1]) {
    await this.call('POST', `/requests/${id}/messages`, message);
  }

  async ask(id: string, question: string) {
    await this.call('POST', `/requests/${id}/question`, { text: question });
  }

  async fail(id: string, reason: string) {
    await this.call('POST', `/requests/${id}/fail`, { reason });
  }

  async createTasks(id: string, tasks: RefinedTask[]) {
    return (await this.call<{ tasks: BoardTask[] }>('POST', `/requests/${id}/tasks`, { tasks })).data.tasks;
  }

  async tasks() {
    return (await this.call<{ tasks: BoardTask[] }>('GET', '/tasks')).data.tasks;
  }

  async createTask(task: Record<string, unknown>) {
    return (await this.call<{ task: BoardTask }>('POST', '/tasks', task)).data.task;
  }

  async patchTask(id: string, patch: Record<string, unknown>) {
    return (await this.call<{ task: BoardTask }>('PATCH', `/tasks/${id}`, patch)).data.task;
  }

  async downloadDesign(ref: string, dir: string): Promise<string> {
    const key = /^hub:(uploads\/[a-f0-9-]{36}\/.*)$/.exec(ref)?.[1];
    if (!key) throw new Error(`referencia de design invalida: ${ref}`);
    const upload = key.split('/')[1];
    const root = join(dir, upload);
    const local = (fileKey: string) => {
      const rel = fileKey.slice(`uploads/${upload}/`.length);
      // Keys come from the hub; still, nothing lands outside this upload's folder.
      if (!rel || rel.split('/').some((p) => !p || p === '..')) throw new Error(`caminho de design invalido no hub: ${fileKey}`);
      return join(root, ...rel.split('/'));
    };
    const fetchFile = async (fileKey: string, dest: string) => {
      const res = await fetch(`${this.url}/ingest/team/designs/${fileKey.split('/').map(encodeURIComponent).join('/')}`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`download do design ${fileKey} falhou: ${res.status}`);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    };

    if (!key.endsWith('/')) {
      const dest = local(key);
      if (!existsSync(dest)) await fetchFile(key, dest);
      return dest;
    }
    if (existsSync(root) && readdirSync(root).length) return root;
    const { files } = (await this.call<{ files: { key: string }[] }>('GET', `/designs?prefix=${encodeURIComponent(key)}`)).data;
    if (!files.length) throw new Error(`o envio de design ${ref} esta vazio no hub`);
    // Every destination is checked before the first byte is written.
    const targets = files.map((f) => ({ key: f.key, dest: local(f.key) }));
    for (const t of targets) await fetchFile(t.key, t.dest);
    return root;
  }

  subscribe(handlers: Parameters<TeamHub['subscribe']>[0]): () => void {
    const wsUrl = `${this.url.replace(/^http/, 'ws')}/ingest/team/ws`;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;
    let disposed = false;

    const open = () => {
      // Node's WebSocket sends headers, so the token never goes in the URL (and the server logs).
      ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${this.token}` } });
      ws.onopen = () => {
        attempt = 0;
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('ping'), PING_MS);
        handlers.onOpen();
      };
      ws.onmessage = (e) => {
        if (e.data === 'pong') return;
        try {
          const signal = JSON.parse(String(e.data)) as TeamSignal;
          if (signal.kind === 'request' || signal.kind === 'task') handlers.onSignal(signal);
        } catch {
          // A frame we do not understand is not worth dropping the socket for.
        }
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        clearInterval(ping);
        handlers.onClose?.();
        if (disposed) return;
        const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt++);
        this.log(`[hub] canal da equipe caiu; reconectando em ${Math.round(delay / 1000)} s`);
        retry = setTimeout(open, delay);
      };
    };

    open();
    return () => {
      disposed = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close();
    };
  }
}
