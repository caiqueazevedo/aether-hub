import { ArrowRight, Bot, Terminal, X } from 'lucide-react';
import { Link } from 'react-router';
import type { AgentSummary } from '../../shared/types';
import { formatAgo } from '../lib/format';
import { Controls } from './Controls';
import { SegmentIcon } from './SegmentIcon';
import { StatusDot } from './StatusDot';
import { TodayStats } from './TodayStats';

/** Floating panel for the node selected on the graph: basics, today's numbers, controls, "Abrir agente". */
export function AgentDetail({ agent, onClose, onChange }: { agent: AgentSummary; onClose(): void; onChange(agent: AgentSummary): void }) {
  const claude = agent.kind === 'claude-code';
  const doing = agent.status === 'working' && agent.lastEvent ? agent.lastEvent.message : null;

  return (
    <aside aria-label={`Detalhes de ${agent.name}`} className="flex min-w-0 flex-col gap-5 rounded-glass border border-glass-edge p-5">
      <div className="flex items-start gap-3">
        <SegmentIcon icon={claude ? Terminal : Bot} tone={claude ? 'signal' : 'accent'} active={agent.status === 'working'} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold tracking-heading">{agent.name}</p>
          <p className="eyebrow mt-1">
            {agent.project || 'sem projeto'} · {claude ? 'Claude Code' : 'runtime'}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Fechar" className="ah-btn ah-btn--ghost text-white/60">
          <X className="size-4" strokeWidth={2} aria-hidden />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={agent.status} paused={agent.paused} />
        {agent.lastSeenAt && <span className="meta">último sinal {formatAgo(agent.lastSeenAt)}</span>}
      </div>

      {agent.description && <p className="text-sm text-white/60">{agent.description}</p>}

      <p className="wrap-anywhere text-sm text-white/60">
        {doing ? (
          <>
            <span className="text-white/40">Fazendo agora: </span>
            <span className="text-white/80">{doing}</span>
          </>
        ) : agent.lastEvent ? (
          <span className="meta">
            Último sinal {formatAgo(agent.lastEvent.ts)}: {agent.lastEvent.message}
          </span>
        ) : (
          <span className="meta">Ainda não reportou nada.</span>
        )}
      </p>

      <TodayStats today={agent.today} />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
        <Controls agent={agent} onChange={onChange} compact />
        <Link to={`/agents/${agent.slug}`} className="ah-btn ah-btn--accent">
          Abrir agente <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
        </Link>
      </div>
    </aside>
  );
}
