import { IssueDraftReferences, IssueText } from './IssueReferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatAgentPlan, ChatPlanTaskStatus } from '../../shared/types';
import { useFleetSignal, useFleetSocket } from '../hooks/fleet-socket';
import { api } from '../lib/api';
import { formatShortTime } from '../lib/format';

const FALLBACK_MS = 20_000;
type State = { plans: ChatAgentPlan[] | undefined; error: string | null; reload: () => void };

export function useChatAgentPlans(roomId?: string): State {
  const [plans, setPlans] = useState<ChatAgentPlan[]>();
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const signalTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { connected } = useFleetSocket();
  const reload = useCallback(() => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    void api.chatPlans(roomId, request.signal).then(
      (data) => {
        if (!request.signal.aborted) { setPlans(data); setError(null); }
      },
      () => {
        if (!request.signal.aborted) setError('Não foi possível atualizar as tarefas.');
      },
    );
  }, [roomId]);

  useEffect(() => {
    reload();
    return () => {
      pending.current?.abort();
      clearTimeout(signalTimer.current);
    };
  }, [reload]);

  useFleetSignal((event) => {
    if (event.kind !== 'resync' && (event.kind !== 'chat-plans' || event.roomId !== roomId)) return;
    clearTimeout(signalTimer.current);
    signalTimer.current = setTimeout(reload, 120);
  });

  useEffect(() => {
    if (connected) return;
    const refreshVisible = () => { if (!document.hidden) reload(); };
    const timer = setInterval(refreshVisible, FALLBACK_MS);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refreshVisible); };
  }, [connected, reload]);

  return { plans, error, reload };
}

const label: Record<ChatPlanTaskStatus, string> = { waiting: 'Aguardando', in_progress: 'Em progresso', done: 'Concluído' };
const color: Record<ChatPlanTaskStatus, string> = { waiting: 'nw-note', in_progress: 'text-acc-strong', done: 'text-ok' };

function PlanDetails({ plan, initialOpen }: { plan: ChatAgentPlan; initialOpen: boolean }) {
  const [opened, setOpened] = useState(initialOpen);
  const counts = { waiting: 0, in_progress: 0, done: 0 };
  plan.tasks.forEach((task) => { counts[task.status]++; });
  const progress = `${counts.done} de ${plan.tasks.length} concluídas`;
  return <details open={opened} onToggle={(event) => setOpened(event.currentTarget.open)} className="nw-card min-w-0 p-2">
    <summary className="cursor-pointer break-words text-sm">
      <strong>{plan.title}</strong>
      <span className="nw-note block">@{plan.agent.slug} · {progress}</span>
    </summary>
    <IssueDraftReferences text={plan.title} />
    <div className="mt-2">
      <progress className="block h-2 w-full accent-acc-strong" value={counts.done} max={plan.tasks.length} aria-label={`Progresso de ${plan.title}`} aria-valuetext={progress} />
      <p className="nw-note my-1 break-words">{counts.in_progress} em progresso · {counts.waiting} aguardando</p>
      <ul aria-label={`Tarefas de ${plan.title}`} className="mt-1 space-y-1">
        {plan.tasks.map((task) => <li key={task.id} className="break-words text-sm">
          <span className="block"><IssueText text={task.title} /></span>
          <span className={`text-xs ${color[task.status]}`}>{label[task.status]}</span>
        </li>)}
      </ul>
      <p className="nw-note mt-2">Atualizado às <time dateTime={new Date(plan.updatedAt).toISOString()}>{formatShortTime(plan.updatedAt)}</time></p>
    </div>
  </details>;
}

export function ChatAgentPlans({ state, nested = false }: { state: State; nested?: boolean }) {
  const { plans, error, reload } = state;
  return <section aria-label="Planos de tarefas dos agentes">
    {!nested && <h2 className="mb-2 font-semibold">Tarefas dos agentes</h2>}
    {error && <p role="status" className="nw-note mb-2">{error}{' '}
      <button type="button" className="nw-link" onClick={reload}>Tentar novamente</button>
    </p>}
    {plans === undefined && !error && <p className="nw-note">Carregando tarefas…</p>}
    {plans?.length === 0 && <p className="nw-note">Nenhum agente publicou tarefas nesta conversa.</p>}
    {!!plans?.length && <ul className="space-y-2" aria-label="Planos recentes">
      {plans.map((plan, index) => <li key={plan.id}><PlanDetails plan={plan} initialOpen={index === 0} /></li>)}
    </ul>}
  </section>;
}
