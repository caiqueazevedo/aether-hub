import { ArrowDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentEvent, AgentSummary, Run } from '../../shared/types';
import { useFleetSignal } from '../hooks/fleet-socket';
import { allEvents } from '../lib/api';
import { formatAgo, formatCost, formatDuration, formatTokens } from '../lib/format';
import { mergeEvents, newerRun } from '../lib/runs';
import { EventRow } from './EventRow';

/** Distance from the bottom, in px, that still counts as "following" the stream. */
const STICK_PX = 48;

/** Wall clock that ticks every second while `live`, so an open run's duration moves. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  return now;
}

interface View {
  run: Run | null;
  events: AgentEvent[];
}

/** Shows `run`; switching to a different run starts its event list empty. */
function focus(view: View, run: Run): View {
  if (view.run?.id === run.id) return { ...view, run: newerRun(view.run, run) };
  return { run, events: [] };
}

/**
 * Folds a pushed batch into the view. A push for the run on screen merges; a
 * push for another run only takes over when that run is live — so a late batch
 * of a run that already ended does not yank the screen away.
 */
export function applyPush(view: View, run: Run, events: AgentEvent[]): View {
  if (view.run?.id === run.id) return { run: newerRun(view.run, run), events: mergeEvents(view.events, events) };
  if (!view.run || run.status === 'running') return { run, events: mergeEvents([], events) };
  return view;
}

export function LiveTab({ agent }: { agent: AgentSummary }) {
  const [view, setView] = useState<View>({ run: agent.activeRun, events: [] });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [following, setFollowing] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const { run, events } = view;
  const activeId = agent.activeRun?.id ?? null;
  const shownId = run?.id ?? null;
  const now = useNow(run?.status === 'running');

  // A new active run replaces the one on screen; a run that just ended stays visible.
  useEffect(() => {
    if (agent.activeRun) setView((v) => focus(v, agent.activeRun!));
    // Keyed on the run id on purpose: every summary push carries a new activeRun object.
  }, [activeId]);

  // Loads the history of the run on screen. The result is merged, never
  // assigned: pushes that land while this request is in flight must survive it.
  useEffect(() => {
    if (!shownId) return;
    let alive = true;
    setError(null);
    allEvents(shownId)
      .then((ev) => alive && setView((v) => (v.run?.id === shownId ? { ...v, events: mergeEvents(v.events, ev) } : v)))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [shownId, attempt]);

  useFleetSignal((s) => {
    if (s.kind === 'resync') {
      setAttempt((n) => n + 1);
      return;
    }
    if (s.kind !== 'events' || s.agentSlug !== agent.slug) return;
    setView((v) => applyPush(v, s.run, s.events));
    if (!following && s.run.id === shownId) setUnseen((n) => n + s.events.length);
  });

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following) el.scrollTop = el.scrollHeight;
  }, [events, following]);

  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
    setFollowing(atBottom);
    if (atBottom) setUnseen(0);
  }

  function jumpToEnd() {
    setFollowing(true);
    setUnseen(0);
  }

  if (!run) {
    return (
      <div className="glass px-6 py-12 text-center">
        <p className="text-lg text-white/80">Nada em andamento.</p>
        <p className="meta mt-1">
          {agent.lastEvent ? `Ocioso desde ${formatAgo(agent.lastEvent.ts)} — último: “${agent.lastEvent.message}”` : 'Este agente ainda não reportou nada.'}
        </p>
      </div>
    );
  }

  const currentStage = [...events].reverse().find((e) => e.type === 'stage');
  const running = run.status === 'running';

  return (
    <section className="glass flex flex-col overflow-hidden" aria-label="Execução ao vivo">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">{running ? 'Agora' : 'Última execução'}</p>
          <p className="truncate font-semibold">{run.title || run.externalId}</p>
        </div>
        {currentStage && running && (
          <div>
            <p className="eyebrow">Estágio</p>
            <p className="text-acc">{currentStage.message}</p>
          </div>
        )}
        <div className="meta text-right">
          <p>{formatDuration((run.endedAt ?? now) - run.startedAt)}</p>
          <p>
            {formatTokens(run.inputTokens + run.outputTokens)} tok · {formatCost(run.costUsd)}
          </p>
        </div>
        {run.cancelRequested && running && <p className="w-full text-sm text-err">Cancelamento pedido — o agente para no próximo passo.</p>}
        {!running && (
          <p className="meta w-full">
            Terminou {run.endedAt ? formatAgo(run.endedAt) : ''} ({run.status === 'done' ? 'concluído' : run.status === 'failed' ? 'falhou' : 'cancelado'})
          </p>
        )}
      </header>

      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-2 text-sm text-err">
          Não foi possível carregar o histórico deste run ({error}). Os eventos novos continuam chegando.
          <button type="button" className="meta text-acc hover:underline" onClick={() => setAttempt((n) => n + 1)}>
            tentar de novo
          </button>
        </p>
      )}

      <div className="relative">
        <div ref={scroller} onScroll={onScroll} data-testid="live-scroller" className="max-h-[60vh] min-h-64 overflow-y-auto px-1 py-2">
          <ul className="flex flex-col">
            {events.map((e) => (
              <EventRow key={e.id} event={e} highlight={running && e.id === currentStage?.id} />
            ))}
          </ul>
          {running && <p className="meta px-4 py-2 text-white/30">aguardando o próximo passo…</p>}
        </div>
        {!following && (
          <button
            type="button"
            onClick={jumpToEnd}
            className="glass absolute right-4 bottom-4 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-white hover:border-acc-40"
          >
            <ArrowDown className="size-4" strokeWidth={2} aria-hidden />
            {unseen > 0 ? `${unseen} novos` : 'Ir para o fim'}
          </button>
        )}
      </div>
    </section>
  );
}
