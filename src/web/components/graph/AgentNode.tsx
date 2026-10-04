import { Pause } from 'lucide-react';
import type { AgentStatus, AgentSummary } from '../../../shared/types';
import { iconOf } from '../AgentIcon';

const LABEL: Record<AgentStatus, string> = { working: 'trabalhando', online: 'online', offline: 'offline' };

interface Props {
  agent: AgentSummary;
  x: number;
  y: number;
  /** Hex height. */
  size: number;
  talking: boolean;
  selected: boolean;
  dim: boolean;
  onClick(): void;
}

/** A hex node positioned by its hex centre: status badge, paused chip, name and a status line. */
export function AgentNode({ agent, x, y, size, talking, selected, dim, onClick }: Props) {
  const { status, paused } = agent;
  const claude = agent.kind === 'claude-code';
  const Icon = iconOf(agent);
  const dense = size < 70;
  const edge =
    status === 'offline' ? 'hex-offline' : talking ? 'hex-talking' : status === 'working' ? 'hex-working' : claude ? 'hex-signal' : '';
  const badge = status === 'working' ? 'bg-acc pulse-ring' : status === 'online' ? 'bg-ok' : 'bg-bg border-2 border-white/30';

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${agent.name}, ${LABEL[status]}${paused ? ', pausado' : ''}`}
      data-status={status}
      data-dim={dim || undefined}
      className={`graph-node absolute flex -translate-x-1/2 flex-col items-center gap-2 text-center transition-opacity duration-200 ${dense ? 'w-[118px]' : 'w-[150px]'} ${dim ? 'opacity-25' : ''}`}
      style={{ left: x, top: y - size / 2 }}
    >
      <span className="relative inline-flex" style={{ height: size }}>
        {status === 'working' && <span aria-hidden className="hex-pulse" style={{ height: size }} />}
        <span className={`hex ${edge} ${selected ? 'hex-selected' : ''}`} style={{ height: size }}>
          <Icon className={selected ? 'text-white' : 'text-white/80'} style={{ width: Math.round(size * 0.34), height: Math.round(size * 0.34) }} strokeWidth={2} aria-hidden />
        </span>
        <span
          aria-hidden
          className={`absolute -right-px size-3.5 rounded-full shadow-[0_0_0_3px_var(--bg)] ${badge}`}
          style={{ top: size * 0.14 }}
        />
        {paused && (
          <span
            aria-hidden
            className="absolute -left-0.5 inline-flex size-[18px] items-center justify-center rounded-full border border-white/20 bg-bg text-white/80"
            style={{ top: size * 0.14 }}
          >
            <Pause className="size-2.5" strokeWidth={2} />
          </span>
        )}
      </span>
      <span className={`flex flex-col items-center gap-0.5 ${dense ? 'max-w-[118px]' : 'max-w-[150px]'}`}>
        <span
          className={`max-w-full truncate font-bold tracking-[-0.015em] ${dense ? 'text-xs' : 'text-sm'} ${selected ? 'text-acc-strong' : 'text-white'}`}
        >
          {agent.name}
        </span>
        <span className={`meta text-[11px] ${talking ? 'text-signal-cyan' : status === 'working' ? 'text-acc-strong' : 'text-white/40'}`}>
          {talking ? 'comunicando' : paused ? 'pausado' : LABEL[status]}
        </span>
      </span>
    </button>
  );
}
