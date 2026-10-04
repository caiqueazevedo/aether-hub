import { ArrowLeft } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { NO_SEGMENT } from '../../shared/types';
import { IconPicker } from '../components/AgentIcon';
import { Controls } from '../components/Controls';
import { HistoryTab } from '../components/HistoryTab';
import { LiveTab } from '../components/LiveTab';
import { ParentPicker } from '../components/ParentPicker';
import { SegmentPicker } from '../components/SegmentPicker';
import { ServicesPanel } from '../components/ServicesPanel';
import { StatusDot } from '../components/StatusDot';
import { TodayTab } from '../components/TodayTab';
import { useAgent, useAgents } from '../hooks/agents';
import { useSegments } from '../hooks/segments';
import { useServices } from '../hooks/services';
import { formatAgo } from '../lib/format';

const TABS = [
  { id: 'live', label: 'Ao vivo' },
  { id: 'today', label: 'Hoje' },
  { id: 'history', label: 'Histórico' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export function AgentView() {
  const { slug = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'live') as TabId;
  const { data: agent, error, loading, replace } = useAgent(slug);
  const segments = useSegments();
  const fleet = useAgents();
  const services = useServices();
  const segment = agent ? (segments.data.find((s) => s.id === agent.segmentId) ?? null) : null;

  const select = (id: TabId) => setParams(id === 'live' ? {} : { tab: id }, { replace: true });

  /** Arrow keys move between tabs, as the ARIA tabs pattern expects. */
  function onTabKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const next = TABS[(TABS.findIndex((t) => t.id === tab) + step + TABS.length) % TABS.length].id;
    select(next);
    document.getElementById(`tab-${next}`)?.focus();
  }

  return (
    <div className="flex flex-col gap-6">
      <Link
        to={agent ? `/s/${segment?.slug ?? NO_SEGMENT}` : '/'}
        className="meta inline-flex w-fit items-center gap-1.5 hover:text-white"
      >
        <ArrowLeft className="size-4" strokeWidth={2} aria-hidden /> {agent ? (segment?.name ?? 'Sem segmento') : 'Segmentos'}
      </Link>

      {error && <p className="glass px-4 py-3 text-err">{error}</p>}
      {loading && !agent && <p className="meta">carregando…</p>}

      {agent && (
        <>
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="eyebrow">
                {agent.project || 'sem projeto'} · {agent.kind === 'claude-code' ? 'Claude Code' : 'runtime'}
              </p>
              <h1 className="text-3xl font-bold tracking-[-0.015em]">{agent.name}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-4">
                <StatusDot status={agent.status} paused={agent.paused} />
                {agent.lastSeenAt && <span className="meta">último sinal {formatAgo(agent.lastSeenAt)}</span>}
                <SegmentPicker agent={agent} segments={segments.data} onChange={replace} />
                <ParentPicker agent={agent} agents={fleet.data} onChange={replace} />
                <IconPicker agent={agent} onChange={replace} />
              </div>
              {agent.description && <p className="mt-2 max-w-2xl text-sm text-white/60">{agent.description}</p>}
            </div>
            <Controls agent={agent} onChange={replace} />
          </header>

          <ServicesPanel services={services.data.filter((s) => s.agentId === agent.id)} onChange={services.replace} />

          <div className="flex gap-1 border-b border-white/10" role="tablist" aria-label="Visões do agente" onKeyDown={onTabKey}>
            {TABS.map((t) => (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => select(t.id)}
                className={`-mb-px border-b-2 px-4 py-2 text-sm transition-colors ${tab === t.id ? 'border-acc text-white' : 'border-transparent text-white/60 hover:text-white'}`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === 'live' && <LiveTab agent={agent} />}
            {tab === 'today' && <TodayTab agent={agent} />}
            {tab === 'history' && <HistoryTab agent={agent} />}
          </div>
        </>
      )}
    </div>
  );
}
