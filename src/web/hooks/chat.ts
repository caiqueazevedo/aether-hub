import { useCallback, useEffect, useState } from 'react';
import type { ChatMessage, OnlineClient, Presence } from '../../shared/types';
import { api } from '../lib/api';
import { mergeMessages } from '../lib/chat';
import { useFleetSignal } from './fleet-socket';

interface ChatState {
  messages: ChatMessage[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

/** The shared conversation: the newest page, then every push; a reconnect catches up from the last id. */
export function useChat() {
  const [state, setState] = useState<ChatState>({ messages: [], hasMore: false, loading: true, error: null });

  const load = useCallback(() => {
    api
      .chat({ limit: 50 })
      .then((r) => setState((s) => ({ ...s, messages: mergeMessages(s.messages, r.messages), hasMore: s.messages.length ? s.hasMore : r.hasMore, loading: false, error: null })))
      .catch((e: Error) => setState((s) => ({ ...s, loading: false, error: e.message })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'chat') setState((st) => ({ ...st, messages: mergeMessages(st.messages, [s.message]) }));
    else if (s.kind === 'resync') load();
  });

  const loadOlder = useCallback(async () => {
    const first = state.messages[0];
    if (!first) return;
    const r = await api.chat({ before: first.id, limit: 50 });
    setState((s) => ({ ...s, messages: mergeMessages(s.messages, r.messages), hasMore: r.hasMore }));
  }, [state.messages]);

  const append = useCallback((m: ChatMessage) => setState((s) => ({ ...s, messages: mergeMessages(s.messages, [m]) })), []);

  return { ...state, loadOlder, append, reload: load };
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
    api
      .presence()
      .then((data) => setState((s) => ({ ...s, data, loading: false, error: null })))
      .catch((e: Error) => setState((s) => ({ ...s, loading: false, error: e.message })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'resync') return load();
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
