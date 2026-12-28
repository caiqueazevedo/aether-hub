import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FleetMessage } from '../../shared/types';

/** `resync` fires after a reconnect: whatever was pushed meanwhile is lost, so views re-read. */
export type SocketSignal = FleetMessage | { kind: 'resync' };
type Listener = (signal: SocketSignal) => void;

interface FleetSocket {
  connected: boolean;
  subscribe(listener: Listener): () => void;
}

const Ctx = createContext<FleetSocket | null>(null);

const MAX_BACKOFF_MS = 15_000;
const PING_MS = 25_000;

export function FleetSocketProvider({ children, url = defaultUrl() }: { children: ReactNode; url?: string }) {
  const listeners = useRef(new Set<Listener>());
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;
    let everOpened = false;
    let disposed = false;

    const emit = (s: SocketSignal) => listeners.current.forEach((l) => l(s));

    const open = () => {
      ws = new WebSocket(url);
      ws.onopen = () => {
        setConnected(true);
        if (everOpened) emit({ kind: 'resync' });
        everOpened = true;
        attempt = 0;
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('ping'), PING_MS);
      };
      ws.onmessage = (e) => {
        if (e.data === 'pong') return;
        try {
          emit(JSON.parse(e.data) as FleetMessage);
        } catch {
          // Ignore frames we do not understand.
        }
      };
      ws.onclose = () => {
        setConnected(false);
        clearInterval(ping);
        if (disposed) return;
        const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt++);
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
  }, [url]);

  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  // Consumers re-render when the connection flips, not on every provider render.
  const value = useMemo<FleetSocket>(() => ({ connected, subscribe }), [connected, subscribe]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function defaultUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/ws?scope=all`;
}

export function useFleetSocket(): FleetSocket {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useFleetSocket fora do FleetSocketProvider');
  return ctx;
}

/** Subscribes for the lifetime of the component; the handler may change freely between renders. */
export function useFleetSignal(handler: Listener) {
  const { subscribe } = useFleetSocket();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe((s) => ref.current(s)), [subscribe]);
}
