import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { EmptyState } from '../components/EmptyState';
import { SegmentForm } from '../components/SegmentForm';
import { SegmentIcon } from '../components/SegmentIcon';
import { TodayStats } from '../components/TodayStats';
import { useAgents } from '../hooks/agents';
import { useSegments } from '../hooks/segments';
import { groupBySegment, summarizeSegment, type SegmentGroup } from '../lib/segments';

function SegmentCard({ group }: { group: SegmentGroup }) {
  const stats = summarizeSegment(group.agents);
  const name = group.segment?.name ?? 'Sem segmento';
  const description = group.segment ? group.segment.description : 'Agentes que ainda não foram colocados em um segmento.';

  return (
    <Link to={`/s/${group.slug}`} className={`glass ah-card flex flex-col gap-4 p-5 ${stats.working ? 'ah-card--working' : ''}`}>
      <div className="flex items-start gap-3">
        <SegmentIcon icon={group.segment?.icon ?? null} active={stats.working > 0} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold tracking-heading">{name}</p>
          {description && <p className="mt-0.5 line-clamp-2 text-sm text-white/60">{description}</p>}
        </div>
      </div>

      <p className="meta flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Agentes por status">
        <span className="text-white/80">
          {stats.total} {stats.total === 1 ? 'agente' : 'agentes'}
        </span>
        {stats.working > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full bg-acc pulse-ring" /> {stats.working} trabalhando
          </span>
        )}
        {stats.online > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full bg-ok" /> {stats.online} online
          </span>
        )}
        {stats.offline > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full border-2 border-white/30" /> {stats.offline} offline
          </span>
        )}
      </p>

      <p className="min-h-5 wrap-anywhere text-sm text-white/60">
        {stats.doingNow ? (
          <>
            <span className="text-white/40">{stats.doingNow.agent}: </span>
            <span className="text-white/80">{stats.doingNow.message}</span>
          </>
        ) : stats.total === 0 ? (
          <span className="meta">Nenhum agente ainda.</span>
        ) : (
          <span className="meta">Ninguém trabalhando agora.</span>
        )}
      </p>

      <TodayStats today={stats.today} />
    </Link>
  );
}

/** Home: one card per segment, then "Sem segmento" when some agent has none. */
export function SegmentsView() {
  const agents = useAgents();
  const segments = useSegments();
  const [creating, setCreating] = useState(false);

  const loading = agents.loading || segments.loading;
  const error = agents.error ?? segments.error;
  const groups = groupBySegment(segments.data, agents.data);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Frota</p>
          <h1 className="text-3xl font-bold tracking-heading">Segmentos</h1>
          <p className="meta mt-1">
            {segments.data.length} {segments.data.length === 1 ? 'segmento' : 'segmentos'} · {agents.data.length}{' '}
            {agents.data.length === 1 ? 'agente' : 'agentes'}
          </p>
        </div>
        {!creating && (
          <button type="button" onClick={() => setCreating(true)} className="ah-btn ah-btn--glass">
            <Plus className="size-4" strokeWidth={2} aria-hidden /> Novo segmento
          </button>
        )}
      </div>

      {creating && (
        <SegmentForm
          onDone={() => {
            setCreating(false);
            segments.reload();
          }}
          onCancel={() => setCreating(false)}
        />
      )}

      {error && <p className="glass px-4 py-3 text-err">{error}</p>}
      {loading && <p className="meta">carregando…</p>}
      {!loading && !error && groups.length === 0 && !creating && (
        <EmptyState title="Nenhum segmento nem agente ainda." hint="Crie um segmento e registre agentes nele." />
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-4">
        {groups.map((g) => (
          <SegmentCard key={g.slug} group={g} />
        ))}
      </div>
    </div>
  );
}
