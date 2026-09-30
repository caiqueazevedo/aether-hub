import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { NO_SEGMENT } from '../../shared/types';
import { AgentDetail } from '../components/AgentDetail';
import { EmptyState } from '../components/EmptyState';
import { SegmentForm } from '../components/SegmentForm';
import { SegmentIcon } from '../components/SegmentIcon';
import { ServicesPanel } from '../components/ServicesPanel';
import { useAgents } from '../hooks/agents';
import { useSegments } from '../hooks/segments';
import { useServices } from '../hooks/services';
import { agentsOfSegment, summarizeSegment } from '../lib/segments';
import { SegmentGraph } from './FleetView';

/** The agents of one segment as a graph; `/s/sem-segmento` shows the ones without a segment. */
export function SegmentView() {
  const { segment: slug = '' } = useParams();
  const navigate = useNavigate();
  const agents = useAgents();
  const segments = useSegments();
  const services = useServices();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const loose = slug === NO_SEGMENT;
  const segment = segments.data.find((s) => s.slug === slug) ?? null;
  const mine = agentsOfSegment(slug, segments.data, agents.data);
  const stats = summarizeSegment(mine);
  const mineIds = new Set(mine.map((a) => a.id));
  const segmentServices = services.data.filter((s) => mineIds.has(s.agentId));
  const loading = agents.loading || segments.loading;
  const detail = mine.find((a) => a.slug === selected) ?? null;

  if (!loading && !loose && !segment) {
    return (
      <div className="p-6">
        <p className="glass px-4 py-3 text-white/80">Este segmento não existe mais.</p>
      </div>
    );
  }

  const panel =
    editing && segment ? (
      <SegmentForm
        segment={segment}
        agentCount={mine.length}
        onDone={({ deleted }) => {
          setEditing(false);
          if (deleted) navigate('/');
          else segments.reload();
        }}
        onCancel={() => setEditing(false)}
      />
    ) : detail ? (
      <AgentDetail agent={detail} onClose={() => setSelected(null)} onChange={agents.replace} />
    ) : null;

  return (
    <div className="flex h-screen min-w-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-6 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <SegmentIcon icon={segment?.icon ?? null} size="sm" active={stats.working > 0} />
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-heading">{segment?.name ?? 'Sem segmento'}</h1>
            <p className="meta text-2xs">
              {stats.working} trabalhando · {stats.online} online · {stats.offline} offline
            </p>
          </div>
        </div>
        {segment && (
          <button
            type="button"
            aria-pressed={editing}
            onClick={() => {
              setEditing((e) => !e);
              setSelected(null);
            }}
            className={`ah-btn ah-btn--control ${editing ? 'ah-btn--pressed' : ''}`}
          >
            <Pencil className="size-4" strokeWidth={2} aria-hidden /> Editar
          </button>
        )}
      </header>

      {segmentServices.length > 0 && (
        // Bounded, so an open log scrolls here instead of squeezing the graph away.
        <div className="max-h-[40vh] shrink-0 overflow-y-auto border-b border-white/10 px-6 py-4">
          <ServicesPanel services={segmentServices} onChange={services.replace} />
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {agents.error || agents.loading ? (
          // Editing the segment does not depend on its agents: the form shows while they load or fail.
          <div className="flex flex-col gap-4 p-6">
            {agents.error ? <p className="glass px-4 py-3 text-err">{agents.error}</p> : <p className="meta">carregando…</p>}
            {panel}
          </div>
        ) : loading ? (
          <p className="meta p-6">carregando…</p>
        ) : mine.length === 0 ? (
          <div className="flex flex-col gap-4 p-6">
            <EmptyState
              title={loose ? 'Todos os agentes já estão em um segmento.' : 'Nenhum agente neste segmento ainda.'}
              hint="Mova um agente para cá pela página dele, no seletor “Segmento”."
            />
            {panel}
          </div>
        ) : (
          <SegmentGraph
            agents={mine}
            selected={selected}
            onSelect={(s) => {
              setSelected(s);
              setEditing(false);
            }}
            panel={panel}
          />
        )}
      </div>
    </div>
  );
}
