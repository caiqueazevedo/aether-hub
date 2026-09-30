import { DurableObject } from 'cloudflare:workers';
import type { FleetMessage } from '../shared/types';
import type { Bindings } from './env';

/** Header the Worker sets on the upgrade it forwards; the room never reads it from a client. */
export const ROOM_TAG_HEADER = 'X-Room-Tag';

/** The team's socket: it only hears about the backlog, not every agent event. */
export const TEAM_TAG = 'team';

const BACKLOG_KINDS: ReadonlySet<FleetMessage['kind']> = new Set(['request', 'task']);

/**
 * One instance for the whole fleet: it only fans out what the Worker already
 * wrote to D1. Hibernatable sockets, so an idle dashboard costs nothing.
 */
export class FleetRoom extends DurableObject<Bindings> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Esperado WebSocket', { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const tag = request.headers.get(ROOM_TAG_HEADER);
    this.ctx.acceptWebSocket(server, tag ? [tag] : []);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(message: FleetMessage): number {
    const data = JSON.stringify(message);
    const forTeam = BACKLOG_KINDS.has(message.kind);
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (!forTeam && this.ctx.getTags(ws).includes(TEAM_TAG)) continue;
      try {
        ws.send(data);
        sent++;
      } catch {
        // A socket that died mid-send is cleaned up by webSocketClose.
      }
    }
    return sent;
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
