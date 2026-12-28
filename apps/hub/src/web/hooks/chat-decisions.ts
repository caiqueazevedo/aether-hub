import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatDecision, ChatDecisionPanel } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal, useFleetSocket } from './fleet-socket';

export function useChatDecisions(roomId?: string) {
  const [data, setData] = useState<ChatDecisionPanel>();
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { connected } = useFleetSocket();
  const reload = useCallback(() => {
    request.current?.abort();
    const pending = new AbortController();
    request.current = pending;
    void api.chatDecisions(roomId, pending.signal).then(
      (result) => { if (!pending.signal.aborted) { setData(result); setError(null); } },
      () => { if (!pending.signal.aborted) setError('Não foi possível atualizar as decisões.'); },
    );
  }, [roomId]);

  useEffect(() => {
    reload();
    return () => {
      request.current?.abort();
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [reload]);

  useFleetSignal((signal) => {
    // The personal inbox can contain questions from other authorized chats.
    if (signal.kind !== 'chat-decisions' && signal.kind !== 'resync') return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(reload, 100);
  });

  useEffect(() => {
    if (connected) return;
    const visible = () => { if (!document.hidden) reload(); };
    const poll = setInterval(visible, 20_000);
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(poll); document.removeEventListener('visibilitychange', visible); };
  }, [connected, reload]);

  function record(decision: ChatDecision) {
    setData((current) => current && {
      ...current, questions: current.questions.map((item) => item.id === decision.id ? decision : item),
    });
  }

  return { data, error, reload, record };
}
