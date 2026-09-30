import { ArrowLeft, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { NO_SEGMENT } from '../../shared/types';
import { SegmentForm } from '../components/SegmentForm';
import { SegmentIcon } from '../components/SegmentIcon';
import { ServicesPanel } from '../components/ServicesPanel';
import { useAgents } from '../hooks/agents';
import { useSegments } from '../hooks/segments';
import { useServices } from '../hooks/services';
import { agentsOfSegment, summarizeSegment } from '../lib/segments';
import { AgentGrid } from './FleetView';

/** The agents of one segment; `/s/sem-segmento` shows the ones without a segment. */
export function SegmentView() {
  const { segment: slug = '' } = useParams();
  const navigate = useNavigate();
  const agents = useAgents();
  const segments = useSegments();
  const services = useServices();
  const [editing, setEditing] = useState(false);

  const loose = slug === NO_SEGMENT;
  const segment = segments.data.find((s) => s.slug === slug) ?? null;
  const mine = agentsOfSegment(slug, segments.data, agents.data);
  const stats = summarizeSegment(mine);
  const mineIds = new Set(mine.map((a) => a.id));
  const segmentServices = services.data.filter((s) => mineIds.has(s.agentId));
  const loading = agents.loading || segments.loading;

  if (!loading && !loose && !segment) {
    return (
      <div className="flex flex-col gap-4">
        <Link to="/" className="meta inline-flex w-fit items-center gap-1.5 hover:text-white">
          <ArrowLeft className="size-4" strokeWidth={2} aria-hidden /> Segmentos
        </Link>
        <p className="glass px-4 py-3 text-white/80">Este segmento não existe mais.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Link to="/" className="meta inline-flex w-fit items-center gap-1.5 hover:text-white">
        <ArrowLeft className="size-4" strokeWidth={2} aria-hidden /> Segmentos
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <SegmentIcon icon={segment?.icon ?? null} />
          <div className="min-w-0">
            <p className="eyebrow">Segmento</p>
            <h1 className="text-3xl font-bold tracking-[-0.015em]">{segment?.name ?? 'Sem segmento'}</h1>
            {(segment?.description || loose) && (
              <p className="mt-1 max-w-2xl text-sm text-white/60">
                {segment?.description || 'Agentes que ainda não foram colocados em um segmento.'}
              </p>
            )}
            <p className="meta mt-1">
              {stats.working} trabalhando · {stats.online} online · {stats.offline} offline
            </p>
          </div>
        </div>
        {segment && !editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="glass inline-flex items-center gap-1.5 px-3 py-2 text-sm text-white/80 hover:border-white/25 hover:text-white"
          >
            <Pencil className="size-4" strokeWidth={2} aria-hidden /> Editar
          </button>
        )}
      </header>

      {segment && editing && (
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
      )}

      <ServicesPanel services={segmentServices} onChange={services.replace} />

      {agents.error && <p className="glass px-4 py-3 text-err">{agents.error}</p>}
      {loading ? (
        <p className="meta">carregando…</p>
      ) : (
        <AgentGrid agents={mine} onChange={agents.replace} empty={loose ? 'Todos os agentes já estão em um segmento.' : 'Nenhum agente neste segmento ainda.'} />
      )}
    </div>
  );
}
