import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentSummary, Run } from '../../shared/types';
import { useFleetSignal } from '../hooks/fleet-socket';
import { api } from '../lib/api';
import { formatCost, localDate } from '../lib/format';
import { upsertRun } from '../lib/runs';
import { Timeline } from './Timeline';

export function DayTimeline({ agent, date, live = false }: { agent: AgentSummary; date: string; live?: boolean }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Runs pushed while a fetch is in flight: folded into its result, not lost to it.
  const pending = useRef<Run[]>([]);
  // Only the latest request may write; an older one resolving late (another date) is ignored.
  const request = useRef(0);

  const load = useCallback(() => {
    const id = ++request.current;
    api
      .runs(agent.slug, date)
      .then((fetched) => {
        if (id !== request.current) return;
        const held = pending.current;
        pending.current = [];
        setRuns((cur) => [...(cur ?? []), ...held].reduce(upsertRun, fetched));
        setError(null);
      })
      .catch((e: Error) => id === request.current && setError(e.message));
  }, [agent.slug, date]);

  useEffect(() => {
    setRuns(null);
    pending.current = [];
    load();
  }, [load]);

  useFleetSignal((s) => {
    if (!live) return;
    if (s.kind === 'resync') load();
    if (s.kind === 'events' && s.agentSlug === agent.slug && localDate(s.run.startedAt) === date) {
      if (!runs) pending.current.push(s.run);
      setRuns((cur) => (cur ? upsertRun(cur, s.run) : cur));
    }
  });

  if (error && !runs) return <p className="glass px-4 py-3 text-err">{error}</p>;
  if (!runs) return <p className="meta px-1">carregando…</p>;

  const cost = runs.reduce((sum, r) => sum + r.costUsd, 0);
  const failed = runs.filter((r) => r.status === 'failed').length;

  return (
    <div className="flex flex-col gap-4">
      <p className="meta">
        {runs.length} {runs.length === 1 ? 'execução' : 'execuções'} · {failed} {failed === 1 ? 'falha' : 'falhas'} · {formatCost(cost)}
      </p>
      {error && <p className="text-sm text-err">Falha ao atualizar ({error}); mostrando a última leitura.</p>}
      <Timeline runs={runs} empty="Nenhuma execução neste dia." />
    </div>
  );
}

export function TodayTab({ agent }: { agent: AgentSummary }) {
  return <DayTimeline agent={agent} date={localDate(Date.now())} live />;
}
