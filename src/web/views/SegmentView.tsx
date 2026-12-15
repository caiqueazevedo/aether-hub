import { ArrowLeft, List, Network, Pencil } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
const MOBILE_QUERY = '(max-width: 767px)';
const subscribeMobile = (fn: () => void) => {
  const query = typeof matchMedia === 'function' ? matchMedia(MOBILE_QUERY) : null;
  query?.addEventListener?.('change', fn);
  return () => query?.removeEventListener?.('change', fn);
};
const mobileSnapshot = () => typeof matchMedia === 'function' && matchMedia(MOBILE_QUERY).matches;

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
  const [preferredView, setPreferredView] = useState<'list' | 'graph' | null>(null);
  const mobile = useSyncExternalStore(subscribeMobile, mobileSnapshot, () => false);
  const view = preferredView ?? (mobile ? 'list' : 'graph');
  const panelRef = useRef<HTMLDivElement>(null);
  const panelTrigger = useRef<HTMLElement | null>(null);

  function openAgent(value: string | null) {
    if (value && document.activeElement instanceof HTMLElement) panelTrigger.current = document.activeElement;
    setSelected(value);
    setEditing(false);
  }

  function closePanel() {
    setEditing(false);
    setSelected(null);
    const trigger = panelTrigger.current;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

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
  const panelKey = editing ? 'edit' : selectedAgent?.slug;
  useEffect(() => {
    if (panelKey) panelRef.current?.focus({ preventScroll: true });
  }, [panelKey]);

  const filteredAgents = filter === 'all' ? mine : mine.filter((a) => a.status === filter);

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
    <div className="flex min-h-[calc(100dvh-var(--ah-header-height,54px))] min-w-0 flex-col">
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
        <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-white/15 p-0.5" role="group" aria-label="Visualização">
          <button type="button" aria-pressed={view === 'list'} onClick={() => setPreferredView('list')} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm aria-pressed:bg-acc-faint">
            <List size={16} aria-hidden /> Lista
          </button>
          <button type="button" aria-pressed={view === 'graph'} onClick={() => setPreferredView('graph')} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm aria-pressed:bg-acc-faint">
            <Network size={16} aria-hidden /> Grafo
          </button>
        </div>
        {segment && (
          <button
            type="button"
            aria-pressed={editing}
            onClick={(e) => {
              if (editing) { closePanel(); return; }
              panelTrigger.current = e.currentTarget;
              setEditing(true);
              setSelected(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-sm transition-colors ${editing ? 'border-acc-40 bg-acc-faint text-white' : 'border-white/10 text-white/80 hover:border-white/25 hover:bg-white/5'}`}
          >
            <Pencil className="size-4" strokeWidth={2} aria-hidden /> Editar
          </button>
        )}
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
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
        ) : view === 'list' ? (
          <div className="min-w-0 px-3 py-4 sm:px-5">
            <GraphFilter value={filter} onChange={setFilter} />
            <ul className="mt-3 grid gap-2 lg:grid-cols-2 xl:grid-cols-3">
              {filteredAgents.map((agent) => (
                <li key={agent.id}>
                  <button type="button" aria-pressed={selected === agent.slug} onClick={() => openAgent(agent.slug)}
                    className="glass flex min-h-12 w-full min-w-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-left aria-pressed:border-acc">
                    <span className="min-w-0 break-words font-bold">{agent.name}</span>
                    <span className="meta shrink-0 text-white/75">{agent.status === 'working' ? 'Trabalhando' : agent.status === 'online' ? 'Online' : 'Offline'}</span>
                  </button>
                </li>
              ))}
            </ul>
            {filteredAgents.length === 0 && <p className="meta mt-4">Nenhum agente neste filtro.</p>}
          </div>
        ) : (
          <div className="relative min-h-[min(75dvh,540px)] flex-1">
          <AgentGraph
            agents={mine}
            links={links}
            selected={selected}
            onSelect={openAgent}
            filter={filter}
            insetRight={panel && !mobile ? PANEL_INSET : 0}
          >
            <div className="absolute top-3.5 left-4 flex items-center gap-2.5">
              <GraphFilter value={filter} onChange={setFilter} />
            </div>
            {!panel && <span className="meta pointer-events-none absolute top-[18px] right-5 hidden text-[11px] text-white/30 sm:block">clique em um agente para ver os detalhes</span>}
          </AgentGraph>
          </div>
        )}

        {panel && (
          <div ref={panelRef} tabIndex={-1} role="region" aria-label="Detalhes do segmento" className={`z-20 flex min-w-0 flex-col overflow-y-auto bg-[#10121d] ${mobile ? 'sticky bottom-0 mt-auto max-h-[min(55dvh,34rem)] w-full border-t border-white/15 p-2' : 'absolute top-3.5 right-4 bottom-3.5 w-[min(340px,calc(100%-32px))] rounded-xl'}`}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } }}
          >
            {editing && segment ? (
              <SegmentForm
                segment={segment}
                agentCount={mine.length}
                onDone={({ deleted }) => {
                  closePanel();
                  if (deleted) navigate('/segmentos');
                  else segments.reload();
                }}
                onCancel={closePanel}
              />
            ) : (
              selectedAgent && (
                <AgentDetail
                  agent={selectedAgent}
                  connections={connectionsOf(selectedAgent.slug, mine, links)}
                  services={services.data.filter((s) => s.agentId === selectedAgent.id)}
                  onClose={closePanel}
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
