import { ArrowLeft, Pencil } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { NO_SEGMENT } from '../../shared/types';
import { AgentDetail } from '../components/graph/AgentDetail';
import { AgentGraph, GraphFilter, type StatusFilter } from '../components/graph/AgentGraph';
import { SegmentForm } from '../components/SegmentForm';
import { SegmentIcon } from '../components/SegmentIcon';
import { useAgents } from '../hooks/agents';
import { useSegments } from '../hooks/segments';
import { useServices } from '../hooks/services';
import { useTalk } from '../hooks/talk';
import { useToast } from '../hooks/toasts';
import { connectionsOf, deriveLinks, linkKey, type GraphLink } from '../lib/graph';
import { agentsOfSegment, summarizeSegment } from '../lib/segments';

/** Width the floating panel takes from the canvas: 340 + its 16px margin + breathing room. */
const PANEL_INSET = 372;

/** A link that starts talking gets a short toast; the first render only records what is already on. */
function useLinkToasts(segment: string, links: GraphLink[], name: (slug: string) => string, ready: boolean) {
  const toast = useToast();
  const prev = useRef<{ segment: string; active: Set<string> } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const active = new Set(links.filter((l) => l.active).map(linkKey));
    if (prev.current?.segment === segment) {
      for (const l of links) {
        if (!l.active || prev.current.active.has(linkKey(l))) continue;
        toast({
          tone: 'signal',
          title: 'Conectado',
          subject: `${name(l.from)} → ${name(l.to)}`,
          chips: [l.kind === 'peer' ? 'par' : 'hierarquia'],
          detail: 'energia fluindo entre os agentes',
          duration: 3500,
        });
      }
    }
    prev.current = { segment, active };
  });
}

/** One segment as a spatial graph; `/s/sem-segmento` shows the agents without a segment. */
export function SegmentView() {
  const { segment: slug = '' } = useParams();
  const navigate = useNavigate();
  const agents = useAgents();
  const segments = useSegments();
  const services = useServices();
  const { talk, now } = useTalk();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const loose = slug === NO_SEGMENT;
  const segment = segments.data.find((s) => s.slug === slug) ?? null;
  const mine = useMemo(() => agentsOfSegment(slug, segments.data, agents.data), [slug, segments.data, agents.data]);
  const links = useMemo(() => deriveLinks(mine, talk, now), [mine, talk, now]);
  const stats = summarizeSegment(mine);
  const talking = links.filter((l) => l.active).length;
  const loading = agents.loading || segments.loading;
  const name = (s: string) => mine.find((a) => a.slug === s)?.name ?? s;
  useLinkToasts(slug, links, name, !loading);

  // A new segment starts with nothing open.
  useEffect(() => {
    setSelected(null);
    setEditing(false);
    setFilter('all');
  }, [slug]);

  const selectedAgent = mine.find((a) => a.slug === selected) ?? null;
  const panel = (editing && segment) || selectedAgent;

  if (!loading && !loose && !segment) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-8">
        <Link to="/segmentos" className="meta inline-flex w-fit items-center gap-1.5 hover:text-white">
          <ArrowLeft className="size-4" strokeWidth={2} aria-hidden /> Segmentos
        </Link>
        <p className="glass px-4 py-3 text-white/80">Este segmento não existe mais.</p>
      </div>
    );
  }

  return (
    <div className="flex h-screen min-w-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <SegmentIcon icon={segment?.icon ?? null} size="sm" active={stats.working > 0} />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold tracking-[-0.015em]">{segment?.name ?? 'Sem segmento'}</h1>
            <p className="meta text-[11px]">
              {stats.working} trabalhando · {stats.online} online · {stats.offline} offline
              {talking > 0 && <span className="text-signal-cyan"> · {talking === 1 ? '1 conexão ativa' : `${talking} conexões ativas`}</span>}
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
            className={`inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-sm transition-colors ${editing ? 'border-acc-40 bg-acc-faint text-white' : 'border-white/10 text-white/80 hover:border-white/25 hover:bg-white/5'}`}
          >
            <Pencil className="size-4" strokeWidth={2} aria-hidden /> Editar
          </button>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
        {agents.error && <p className="glass absolute top-14 left-4 z-10 px-4 py-3 text-err">{agents.error}</p>}
        {loading ? (
          <p className="meta p-6">carregando…</p>
        ) : mine.length === 0 ? (
          <div className="p-6">
            <div className="glass px-6 py-12 text-center">
              <p className="text-lg">{loose ? 'Todos os agentes já estão em um segmento.' : 'Nenhum agente neste segmento ainda.'}</p>
              <p className="meta mt-1">Mova um agente para cá pela página dele, no seletor “Segmento”.</p>
            </div>
          </div>
        ) : (
          <AgentGraph
            agents={mine}
            links={links}
            selected={selected}
            onSelect={(s) => {
              setSelected(s);
              setEditing(false);
            }}
            filter={filter}
            insetRight={panel ? PANEL_INSET : 0}
          >
            <div className="absolute top-3.5 left-4 flex items-center gap-2.5">
              <GraphFilter value={filter} onChange={setFilter} />
            </div>
            {!panel && <span className="meta pointer-events-none absolute top-[18px] right-5 hidden text-[11px] text-white/30 sm:block">clique em um agente para ver os detalhes</span>}
          </AgentGraph>
        )}

        {panel && (
          <div className="absolute top-3.5 right-4 bottom-3.5 flex w-[min(340px,calc(100%-32px))] flex-col overflow-y-auto">
            {editing && segment ? (
              <SegmentForm
                segment={segment}
                agentCount={mine.length}
                onDone={({ deleted }) => {
                  setEditing(false);
                  if (deleted) navigate('/segmentos');
                  else segments.reload();
                }}
                onCancel={() => setEditing(false)}
              />
            ) : (
              selectedAgent && (
                <AgentDetail
                  agent={selectedAgent}
                  connections={connectionsOf(selectedAgent.slug, mine, links)}
                  services={services.data.filter((s) => s.agentId === selectedAgent.id)}
                  onClose={() => setSelected(null)}
                  onChange={agents.replace}
                  onServiceChange={services.replace}
                />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
