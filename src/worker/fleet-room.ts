import { DurableObject } from 'cloudflare:workers';
import type { FleetMessage } from '../shared/types';
import type { Bindings } from './env';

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
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(message: FleetMessage): number {
    const data = JSON.stringify(message);
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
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
