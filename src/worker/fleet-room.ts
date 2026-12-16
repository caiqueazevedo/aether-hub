import { DurableObject } from 'cloudflare:workers';
import type { FleetMessage, OnlineClient } from '../shared/types';
import { roomAudience, type ChatAudience } from './chat-rooms';
import type { ChatMessage } from '../shared/types';
import type { Bindings } from './env';

/** Headers the Worker sets on the upgrade it forwards; the room never reads them from a client. */
export const ROOM_TAG_HEADER = 'X-Room-Tag';
export const ROOM_IDENTITY_HEADER = 'X-Room-Identity';

/** The team's socket: it only hears about the backlog, not every agent event. */
export const TEAM_TAG = 'team';

/** An agent's chat listener: the conversation, who is online and the board. */
export const CHAT_TAG = 'chat';
export const MULTICHAT_TAG = 'multichat';
export const DASH_MULTICHAT_TAG = 'dash-multichat';

const TAG_KINDS: Record<string, ReadonlySet<FleetMessage['kind']>> = {
  [TEAM_TAG]: new Set(['request', 'task']),
  [CHAT_TAG]: new Set(['chat', 'presence', 'task']),
  [MULTICHAT_TAG]: new Set(['chat', 'presence', 'task']),
};

export interface SocketIdentity {
  kind: 'human' | 'agent';
  id: string;
  name: string;
}

interface Attachment extends SocketIdentity {
  since: number;
}

export function identityHeader(identity: SocketIdentity): string {
  return encodeURIComponent(JSON.stringify(identity));
}

function parseIdentity(raw: string | null): SocketIdentity | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as Partial<SocketIdentity>;
    if ((v.kind === 'human' || v.kind === 'agent') && typeof v.id === 'string' && typeof v.name === 'string') {
      return { kind: v.kind, id: v.id, name: v.name };
    }
  } catch {
    // An upgrade without a readable identity is just not counted as online.
  }
  return null;
}

/**
 * One instance for the whole fleet: it only fans out what the Worker already
 * wrote to D1, and knows who has a socket open. Hibernatable sockets, so an
 * idle dashboard costs nothing; identities ride on each socket's attachment.
 */
export class FleetRoom extends DurableObject<Bindings> {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    // A dashboard sends this every 25 seconds. Don't wake the room just for a heartbeat.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Esperado WebSocket', { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const tag = request.headers.get(ROOM_TAG_HEADER);
    this.ctx.acceptWebSocket(server, tag ? [tag] : []);
    const identity = parseIdentity(request.headers.get(ROOM_IDENTITY_HEADER));
    if (identity) {
      server.serializeAttachment({ ...identity, since: Date.now() } satisfies Attachment);
      this.broadcastPresence({ skip: server });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(message: FleetMessage, skip?: WebSocket, audience?: ChatAudience): number {
    const data = JSON.stringify(message);
    // The actor identity is for dashboard echo suppression, not for team/listener clients.
    const tagged = message.kind === 'task' && message.change
      ? JSON.stringify({ kind: 'task', task: message.task })
      : data;
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue;
      const tags = this.ctx.getTags(ws);
      const tag = tags.find((t) => t in TAG_KINDS);
      if (tag && !TAG_KINDS[tag].has(message.kind)) continue;
      // Older listeners do not preserve conversation IDs when they reply.
      const privateRoom = message.kind === 'chat' ? message.message.roomId : (message.kind === 'chat-card' || message.kind === 'chat-plans' || message.kind === 'chat-decisions') ? message.roomId : undefined;
      if (privateRoom) {
        if (!audience || tag === CHAT_TAG || tag === TEAM_TAG) continue;
        const identity = ws.deserializeAttachment() as Attachment | null;
        if (!identity || (identity.kind === 'human'
          ? !tags.includes(DASH_MULTICHAT_TAG) || identity.id.toLowerCase() !== audience.owner
          : tag !== MULTICHAT_TAG || !audience.agents.includes(identity.id))) continue;
      }
      try {
        ws.send(tag ? tagged : data);
        sent++;
      } catch {
        // A socket that died mid-send is cleaned up by webSocketClose.
      }
    }
    return sent;
  }

  publishChat(message: ChatMessage, audience?: ChatAudience): number {
    return this.broadcast({ kind: 'chat', message }, undefined, audience);
  }

  publishChatCard(messageId: number, roomId?: string, audience?: ChatAudience): number {
    return this.broadcast({ kind: 'chat-card', messageId, ...(roomId ? { roomId } : {}) }, undefined, audience);
  }

  publishChatPlans(roomId?: string, audience?: ChatAudience): number {
    return this.broadcast({ kind: 'chat-plans', ...(roomId ? { roomId } : {}) }, undefined, audience);
  }

  publishChatDecisions(roomId?: string, audience?: ChatAudience): number {
    return this.broadcast({ kind: 'chat-decisions', ...(roomId ? { roomId } : {}) }, undefined, audience);
  }

  /** Closes every socket of one identity (a removed agent); the others see it leave. */
  disconnect(kind: SocketIdentity['kind'], id: string): number {
    let closed = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a || a.kind !== kind || a.id !== id) continue;
      try {
        ws.close(4401, 'removido');
      } catch {
        // Already closing.
      }
      closed++;
    }
    if (closed) this.broadcast({ kind: 'presence', online: this.online().filter((o) => !(o.kind === kind && o.id === id)) });
    return closed;
  }

  /** Everyone with a socket open, one entry per person or agent however many tabs. */
  online(exclude?: WebSocket): OnlineClient[] {
    const byKey = new Map<string, OnlineClient>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude || ws.readyState !== WebSocket.OPEN) continue;
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      const key = `${a.kind}:${a.id}`;
      const current = byKey.get(key);
      if (current) {
        current.connections++;
        current.since = Math.min(current.since, a.since);
      } else {
        byKey.set(key, { kind: a.kind, id: a.id, name: a.name, connections: 1, since: a.since });
      }
    }
    return [...byKey.values()].sort((x, y) => x.kind.localeCompare(y.kind) || x.name.localeCompare(y.name));
  }

  /** A socket that just joined reads the list itself; one that left is no longer in it. */
  private broadcastPresence({ skip, gone }: { skip?: WebSocket; gone?: WebSocket }) {
    this.broadcast({ kind: 'presence', online: this.online(gone) }, skip ?? gone);
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    // Keep-alive from the client; nothing else is accepted inbound.
    if (message === 'ping') ws.send('pong');
  }

  webSocketClose(ws: WebSocket, code: number): void {
    try {
      // 1005/1006 are reserved and cannot be echoed back.
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closing');
    } catch {
      // Already closed by the runtime's auto-reply.
    }
    if (ws.deserializeAttachment()) this.broadcastPresence({ gone: ws });
  }

  webSocketError(ws: WebSocket): void {
    if (ws.deserializeAttachment()) this.broadcastPresence({ gone: ws });
  }
}

export function fleetRoom(env: Bindings) {
  return env.FLEET_ROOM.get(env.FLEET_ROOM.idFromName('fleet'));
}

/**
 * Fans messages out after the response is sent. A failure here loses nothing —
 * D1 already has the data and a reconnecting dashboard re-reads it — but it
 * must be logged, or "the panel stopped updating live" has no trail at all.
 */
export function pushToFleet(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Bindings, build: () => Promise<FleetMessage[]>): void {
  ctx.waitUntil(
    (async () => {
      const room = fleetRoom(env);
      for (const message of await build()) await room.broadcast(message);
    })().catch((err) => console.error('[agent-hub] broadcast falhou', err)),
  );
}

export function pushChat(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Bindings, message: ChatMessage): void {
  ctx.waitUntil((async () => {
    const audience = message.roomId ? await roomAudience(env.DB, message.roomId) : null;
    await fleetRoom(env).publishChat(message, audience ?? undefined);
  })().catch((err) => console.error('[agent-hub] broadcast de chat falhou', err)));
}

export function pushChatCard(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Bindings, messageId: number, roomId?: string): void {
  ctx.waitUntil((async () => {
    const audience = roomId ? await roomAudience(env.DB, roomId) : null;
    await fleetRoom(env).publishChatCard(messageId, roomId, audience ?? undefined);
  })().catch((err) => console.error('[agent-hub] atualização de cartão falhou', err)));
}

export function pushChatPlans(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Bindings, roomId?: string): void {
  ctx.waitUntil((async () => {
    const audience = roomId ? await roomAudience(env.DB, roomId) : null;
    await fleetRoom(env).publishChatPlans(roomId, audience ?? undefined);
  })().catch((err) => console.error('[agent-hub] atualização de planos do chat falhou', err)));
}

export function pushChatDecisions(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Bindings, roomId?: string): void {
  ctx.waitUntil((async () => {
    const audience = roomId ? await roomAudience(env.DB, roomId) : null;
    await fleetRoom(env).publishChatDecisions(roomId, audience ?? undefined);
  })().catch((err) => console.error('[agent-hub] atualização de decisões falhou', err)));
}

/** Forwards an authenticated upgrade to the room, with the tag and identity only the Worker may set. */
export function joinRoom(env: Bindings, raw: Request, identity: SocketIdentity, tag?: string): Promise<Response> {
  const upgrade = new Request(raw);
  upgrade.headers.delete(ROOM_TAG_HEADER);
  upgrade.headers.delete(ROOM_IDENTITY_HEADER);
  if (tag) upgrade.headers.set(ROOM_TAG_HEADER, tag);
  upgrade.headers.set(ROOM_IDENTITY_HEADER, identityHeader(identity));
  return fleetRoom(env).fetch(upgrade);
}
