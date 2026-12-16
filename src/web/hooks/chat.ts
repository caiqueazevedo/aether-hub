import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage, OnlineClient, Presence } from '../../shared/types';
import { api } from '../lib/api';
import { mergeMessages } from '../lib/chat';
import { useFleetSignal } from './fleet-socket';

const PAGE_SIZE = 50;

interface ChatState {
  messages: ChatMessage[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  loadingOlder: boolean;
  olderError: string | null;
}

const empty: ChatState = {
  messages: [], hasMore: false, loading: true, error: null, loadingOlder: false, olderError: null,
};

/** Keep the forward recovery cursor independent of both older pages and live arrivals. */
export function useChat(roomId?: string) {
  const [state, setState] = useState(empty);
  const snapshot = useRef(empty);
  const generation = useRef(0);
  const older = useRef<Promise<boolean> | null>(null);
  const cursor = useRef<number | null>(null);
  const recovering = useRef(false);

  const update = useCallback((patch: Partial<ChatState>, incoming?: ChatMessage[]) => {
    const next = { ...snapshot.current, ...patch };
    if (incoming?.length) next.messages = mergeMessages(next.messages, incoming);
    snapshot.current = next;
    setState(next);
  }, []);

  // The POST can still succeed while the socket is offline; it is not a recovery cursor.
  const append = useCallback((message: ChatMessage) => update({}, [message]), [update]);

  const reload = useCallback(async () => {
    const ticket = ++generation.current;
    recovering.current = true;
    update({ error: null });
    try {
      if (cursor.current === null) {
        const page = await api.chat({ roomId, limit: PAGE_SIZE });
        if (ticket !== generation.current) return;
        update({ hasMore: page.hasMore, loading: false }, page.messages);
      } else {
        let more = true;
        while (more) {
          const after: number = cursor.current;
          const page = await api.chat({ roomId, after, limit: PAGE_SIZE });
          if (ticket !== generation.current) return;
          const last = page.messages.at(-1)?.id ?? after;
          if (page.hasMore && last <= after) throw new Error('Não foi possível sincronizar as mensagens.');
          cursor.current = last;
          update({}, page.messages);
          more = page.hasMore;
        }
      }
      cursor.current = snapshot.current.messages.at(-1)?.id ?? 0;
      recovering.current = false;
    } catch (err) {
      // Keep the cursor pinned to the last confirmed page until a successful retry.
      if (ticket === generation.current) update({ loading: false, error: (err as Error).message });
    }
  }, [roomId, update]);

  useEffect(() => {
    void reload();
    return () => { generation.current++; };
  }, [reload]);

  useFleetSignal((signal) => {
    if (signal.kind === 'chat' && signal.message.roomId === roomId) {
      append(signal.message);
      if (!recovering.current && cursor.current !== null) cursor.current = Math.max(cursor.current, signal.message.id);
    } else if (signal.kind === 'resync') void reload();
  });

  const loadOlder = useCallback((): Promise<boolean> => {
    if (older.current) return older.current;
    const { messages, hasMore } = snapshot.current;
    const before = messages[0]?.id;
    if (!before || !hasMore) return Promise.resolve(false);
    update({ loadingOlder: true, olderError: null });
    older.current = api.chat({ roomId, before, limit: PAGE_SIZE })
      .then((page) => {
        const progressed = (page.messages[0]?.id ?? before) < before;
        update({ hasMore: page.hasMore && progressed }, page.messages);
        return progressed;
      })
      .catch((err: Error) => {
        update({ olderError: err.message });
        return false;
      })
      .finally(() => {
        older.current = null;
        update({ loadingOlder: false });
      });
    return older.current;
  }, [roomId, update]);

  const loadThrough = useCallback(async (id: number): Promise<boolean> => {
    if (!Number.isSafeInteger(id) || id < 1) return false;
    const ticket = generation.current;
    while (ticket === generation.current && (snapshot.current.messages[0]?.id ?? 0) > id) {
      if (!(await loadOlder())) break;
    }
    return snapshot.current.messages.some((m) => m.id === id);
  }, [loadOlder]);

  return { ...state, loadOlder, loadThrough, append, reload };
}

// Coalesce the shell identity lookup and chat/connections initial requests. Never cache credentials.
let pending: Promise<Presence> | null = null;
export function readPresence() {
  pending ??= api.presence().finally(() => { pending = null; });
  return pending;
}

interface PresenceState {
  data: Presence | null;
  online: OnlineClient[];
  loading: boolean;
  error: string | null;
}

/** Who can get in and who is connected; the `presence` push keeps the online flags live. */
export function usePresence() {
  const [state, setState] = useState<PresenceState>({ data: null, online: [], loading: true, error: null });

  const load = useCallback(() => {
    readPresence()
      .then((data) => setState((s) => ({ ...s, data, loading: false, error: null })))
      .catch((e: Error) => setState((s) => ({ ...s, loading: false, error: e.message })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'resync') return load();
    if (s.kind === 'agent-removed') {
      setState((st) => (st.data ? { ...st, data: { ...st.data, agents: st.data.agents.filter((a) => a.slug !== s.slug) } } : st));
      return;
    }
    if (s.kind === 'agent') {
      setState((st) => {
        if (!st.data) return st;
        if (!st.data.agents.some((a) => a.slug === s.agent.slug)) {
          load();
          return st;
        }
        const agents = st.data.agents.map((a) => (a.slug === s.agent.slug ? { ...a, name: s.agent.name, status: s.agent.status, lastSeenAt: s.agent.lastSeenAt } : a));
        return { ...st, data: { ...st.data, agents } };
      });
      return;
    }
    if (s.kind !== 'presence') return;
    setState((st) => {
      if (!st.data) return { ...st, online: s.online };
      const humans = new Set(s.online.filter((o) => o.kind === 'human').map((o) => o.id));
      const agentIds = new Set(s.online.filter((o) => o.kind === 'agent').map((o) => o.id));
      const unknown = s.online.some((o) => (o.kind === 'human' ? !st.data!.members.some((m) => m.email === o.id) : !st.data!.agents.some((a) => a.slug === o.id)));
      if (unknown) load();
      return {
        ...st,
        online: s.online,
        data: {
          ...st.data,
          members: st.data.members.map((m) => ({ ...m, online: humans.has(m.email) })),
          agents: st.data.agents.map((a) => ({ ...a, online: agentIds.has(a.slug) })),
        },
      };
    });
  });

  return { ...state, reload: load };
}
