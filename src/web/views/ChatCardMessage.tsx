import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatCardAction, ChatCardDraft, ChatCardState } from '../../shared/types';
import { useFleetSignal } from '../hooks/fleet-socket';
import { api } from '../lib/api';
import { ChatCardView } from './ChatCards';

export function ChatCardMessage({ messageId, roomId, card }: { messageId: number; roomId?: string; card: ChatCardDraft }) {
  const [state, setState] = useState<ChatCardState>();
  const [loadError, setLoadError] = useState(false);
  const serial = useRef(0);
  const mutating = useRef(false);
  const queued = useRef(false);
  const refresh = useCallback(async () => {
    if (mutating.current) { queued.current = true; return; }
    const request = ++serial.current;
    setLoadError(false);
    try {
      const next = await api.chatCardState(messageId, roomId);
      if (request === serial.current) setState(next);
    } catch {
      if (request === serial.current) setLoadError(true);
    }
  }, [messageId, roomId]);

  useEffect(() => {
    void refresh();
    return () => { serial.current++; };
  }, [refresh]);

  useFleetSignal((event) => {
    if (event.kind === 'resync' || (event.kind === 'chat-card' && event.messageId === messageId && event.roomId === roomId)) void refresh();
  });

  async function mutate(action: ChatCardAction) {
    if (mutating.current) throw new Error('Aguarde a atualização anterior.');
    mutating.current = true;
    const request = ++serial.current;
    try {
      const next = await api.chatCardState(messageId, roomId, action);
      if (request === serial.current) { setState(next); setLoadError(false); }
    } finally {
      mutating.current = false;
      if (queued.current && request === serial.current) { queued.current = false; void refresh(); }
    }
  }

  return <>
    <ChatCardView card={card} state={state} unavailable={loadError} onVote={(selection) => mutate({ kind: 'poll', selection })}
      onCheck={(key, checked) => mutate({ kind: 'checklist', key, checked })} />
    {loadError && <p className="nw-note" role="status">Não foi possível atualizar o cartão.{' '}
      <button type="button" className="nw-link" onClick={() => void refresh()}>Tentar novamente</button>
    </p>}
  </>;
}
