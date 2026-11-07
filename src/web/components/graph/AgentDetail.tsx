import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { Link } from 'react-router';
import type { AgentSummary, FleetService } from '../../../shared/types';
import { formatAgo, formatCost } from '../../lib/format';
import type { Connection } from '../../lib/graph';
import { iconOf } from '../AgentIcon';
import { Controls } from '../Controls';
import { HexIcon } from '../SegmentIcon';
import { ServicesPanel } from '../ServicesPanel';
import { StatusDot } from '../StatusDot';

interface Props {
  agent: AgentSummary;
  connections: Connection[];
  services: FleetService[];
  onClose(): void;
  onChange(agent: AgentSummary): void;
  onServiceChange(service: FleetService): void;
}

/** The floating panel for the node selected in the graph. */
export function AgentDetail({ agent, connections, services, onClose, onChange, onServiceChange }: Props) {
  const claude = agent.kind === 'claude-code';
  const doing = agent.status === 'working' && agent.lastEvent ? agent.lastEvent.message : null;

  return (
    <aside aria-label={`Detalhes de ${agent.name}`} className="flex min-w-0 flex-col gap-5 rounded-[14px] border border-[var(--glass-edge)] p-5">
      <div className="flex items-start gap-3">
        <HexIcon icon={iconOf(agent)} tone={claude ? 'signal' : 'accent'} active={agent.status === 'working'} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-bold tracking-[-0.015em]">{agent.name}</h2>
          <p className="eyebrow mt-1">
            {agent.project || 'sem projeto'} · {claude ? 'Claude Code' : 'runtime'}
          </p>
        </div>
        <button type="button" aria-label="Fechar" onClick={onClose} className="rounded-[9px] p-1.5 text-white/60 hover:bg-white/5 hover:text-white">
          <X className="size-4" strokeWidth={2} aria-hidden />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <StatusDot status={agent.status} paused={agent.paused} />
        {agent.lastSeenAt && <span className="meta">último sinal {formatAgo(agent.lastSeenAt)}</span>}
      </div>

      {agent.description && <p className="text-sm text-white/60">{agent.description}</p>}

      <p className="text-sm break-words text-white/60">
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

      <dl className="flex gap-5">
        <div>
          <dt className="eyebrow">Hoje</dt>
          <dd className="meta text-white/80">{agent.today.runs} runs</dd>
        </div>
        <div>
          <dt className="eyebrow">Falhas</dt>
          <dd className={`meta ${agent.today.failures ? 'text-err' : 'text-white/80'}`}>{agent.today.failures}</dd>
        </div>
        <div>
          <dt className="eyebrow">Custo</dt>
          <dd className="meta text-white/80">{formatCost(agent.today.costUsd)}</dd>
        </div>
      </dl>

      {connections.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="eyebrow">Conexões</p>
          <ul className="flex flex-col gap-0.5">
            {connections.map((c) => {
              const Arrow = c.direction === 'in' ? ArrowLeft : ArrowRight;
              return (
                <li key={c.slug} className="flex items-center gap-2.5 rounded-[9px] px-2 py-1.5 hover:bg-white/[0.03]">
                  <Arrow className={`size-4 shrink-0 ${c.active ? 'text-signal-cyan' : 'text-white/30'}`} strokeWidth={2} aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-sm text-white/80">{c.name}</span>
                  {c.active ? <span className="meta blink text-signal-cyan">comunicando</span> : <span className="meta text-white/30">{c.relation}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ServicesPanel services={services} onChange={onServiceChange} stacked />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
        <Controls agent={agent} onChange={onChange} compact />
        <Link
          to={`/agents/${agent.slug}`}
          className="inline-flex items-center gap-1.5 rounded-[9px] border border-acc-40 bg-acc-faint px-4 py-2 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
        >
          Abrir agente <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
        </Link>
      </div>
    </aside>
  );
}
