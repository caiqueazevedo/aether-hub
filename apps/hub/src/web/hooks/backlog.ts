import { useCallback, useEffect, useState } from 'react';
import type { BacklogRequest, BoardTask, RequestDetail } from '../../shared/types';
import { api } from '../lib/api';
import { upsert } from '../lib/backlog';
import { useFleetSignal } from './fleet-socket';

interface ListState<T> {
  data: T[];
  error: string | null;
  loading: boolean;
}

/** Requests, kept current by the `request` push the hub sends on every change. */
export function useRequests(): ListState<BacklogRequest> & { reload(): void } {
  const [state, setState] = useState<ListState<BacklogRequest>>({ data: [], error: null, loading: true });

  const load = useCallback(() => {
    api
      .requests()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'request') setState((st) => ({ ...st, data: upsert(st.data, s.request) }));
    else if (s.kind === 'resync') load();
  });

  return { ...state, reload: load };
}

export function useTasks(): ListState<BoardTask> & { reload(): void; replace(task: BoardTask): void } {
  const [state, setState] = useState<ListState<BoardTask>>({ data: [], error: null, loading: true });

  const load = useCallback(() => {
    api
      .tasks()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(load, [load]);

  const replace = useCallback((task: BoardTask) => setState((st) => ({ ...st, data: upsert(st.data, task) })), []);

  useFleetSignal((s) => {
    if (s.kind === 'task') replace(s.task);
    else if (s.kind === 'resync') load();
  });

  return { ...state, reload: load, replace };
}

interface DetailState {
  data: RequestDetail | null;
  error: string | null;
  loading: boolean;
}

/**
 * One request with its conversation. A push carries the new message itself,
 * so the conversation grows live without a re-read; a new task re-reads.
 */
export function useRequestDetail(id: string): DetailState & { reload(): void } {
  const [state, setState] = useState<DetailState>({ data: null, error: null, loading: true });

  const load = useCallback(() => {
    api
      .request(id)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState({ data: null, error: e.message, loading: false }));
  }, [id]);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'resync') return load();
    if (s.kind === 'task' && s.task.requestId === id) return load();
    if (s.kind !== 'request' || s.request.id !== id) return;
    setState((st) => {
      if (!st.data) return st;
      const { message } = s;
      const messages = message && !st.data.messages.some((m) => m.id === message.id) ? [...st.data.messages, message] : st.data.messages;
      return { ...st, data: { ...st.data, request: s.request, messages } };
    });
  });

  return { ...state, reload: load };
}
