import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentEvent, Run, RunStatus } from '../../shared/types';
import { allEvents } from '../lib/api';
import { formatCost, formatDuration, formatShortTime, formatTokens } from '../lib/format';
import { EventRow } from './EventRow';

const MILESTONES = new Set(['stage', 'error', 'state']);

const STATUS: Record<RunStatus, { label: string; cls: string }> = {
  running: { label: 'em andamento', cls: 'text-acc' },
  done: { label: 'concluído', cls: 'text-ok' },
  failed: { label: 'falhou', cls: 'text-err' },
  cancelled: { label: 'cancelado', cls: 'text-white/60' },
};

export function milestones(events: AgentEvent[]): AgentEvent[] {
  return events.filter((e) => MILESTONES.has(e.type) || e.level === 'error');
}

function RunCard({ run, now }: { run: Run; now: number }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<AgentEvent[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    allEvents(run.id)
      .then((ev) => alive && setEvents(ev))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // lastEventAt: re-read an open card when the run moves.
  }, [open, run.id, run.lastEventAt]);

  const status = STATUS[run.status];
  const duration = (run.endedAt ?? now) - run.startedAt;
  const shown = events ? (showAll ? events : milestones(events)) : [];

  return (
    <li className="relative pl-8">
      <span
        aria-hidden
        className={`absolute top-4 left-[7px] size-3 rounded-full border-2 ${run.status === 'running' ? 'border-acc bg-acc pulse-ring' : run.status === 'failed' ? 'border-err bg-black' : 'border-white/40 bg-black'}`}
      />
      <div className="glass">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-4 px-4 py-3 text-left">
          <span className="meta shrink-0 text-white/80">{formatShortTime(run.startedAt)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{run.title || run.externalId}</span>
            {run.summary && <span className="block truncate text-sm text-white/60">{run.summary}</span>}
          </span>
          <span className="hidden shrink-0 flex-col items-end sm:flex">
            <span className={`text-sm ${status.cls}`}>{status.label}</span>
            <span className="meta">
              {formatDuration(duration)}
              {run.costUsd > 0 && ` · ${formatCost(run.costUsd)}`}
              {run.inputTokens + run.outputTokens > 0 && ` · ${formatTokens(run.inputTokens + run.outputTokens)} tok`}
            </span>
          </span>
          <ChevronDown className={`size-4 shrink-0 text-white/40 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={2} aria-hidden />
        </button>
        {open && (
          <div className="border-t border-white/10 px-2 py-2">
            {error && <p className="px-3 py-2 text-sm text-err">{error}</p>}
            {!events && !error && <p className="meta px-3 py-2">carregando…</p>}
            {events && (
              <>
                <ul className="flex flex-col">
                  {shown.map((e) => (
                    <EventRow key={e.id} event={e} />
                  ))}
                  {shown.length === 0 && <li className="meta px-3 py-2">Nenhum marco neste run.</li>}
                </ul>
                {events.length > shown.length || showAll ? (
                  <button type="button" className="meta mx-3 my-1 text-acc hover:underline" onClick={() => setShowAll((s) => !s)}>
                    {showAll ? 'mostrar só os marcos' : `ver todos os ${events.length} eventos`}
                  </button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function Timeline({ runs, empty }: { runs: Run[]; empty: string }) {
  const now = Date.now();
  if (runs.length === 0) return <p className="glass px-4 py-8 text-center text-white/60">{empty}</p>;
  return (
    <ol className="relative flex flex-col gap-3 before:absolute before:top-2 before:bottom-2 before:left-[12px] before:w-px before:bg-white/10">
      {runs.map((r) => (
        <RunCard key={r.id} run={r} now={now} />
      ))}
    </ol>
  );
}
