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

/**
 * A hex node positioned by its hex centre, with a status badge and a paused
 * chip. The name shows to the right on hover or keyboard focus; the status is
 * the badge's colour, explained by the canvas legend.
 */
export function AgentNode({ agent, x, y, size, talking, selected, dim, onClick }: Props) {
  const { status, paused } = agent;
  const claude = agent.kind === 'claude-code';
  const Icon = iconOf(agent);
  const edge =
    status === 'offline' ? 'hex-offline' : talking ? 'hex-talking' : status === 'working' ? 'hex-working' : claude ? 'hex-signal' : '';
  const badge = status === 'working' ? 'bg-acc pulse-ring' : status === 'online' ? 'bg-ok' : 'bg-bg border-2 border-white/30';

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${agent.name}, ${talking ? 'comunicando' : LABEL[status]}${paused ? ', pausado' : ''}`}
      data-status={status}
      data-talking={talking || undefined}
      data-dim={dim || undefined}
      // The hovered node comes to the front, so its name lands above the neighbouring hexes.
      className={`graph-node group absolute flex -translate-x-1/2 transition-opacity duration-200 hover:z-30 focus-visible:z-30 ${dim ? 'opacity-25' : ''}`}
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
      <span
        aria-hidden
        className={`pointer-events-none absolute top-1/2 left-full z-10 ml-3 -translate-y-1/2 rounded-[9px] border border-white/10 bg-[rgb(7_8_15/0.85)] px-2.5 py-1 text-sm font-bold tracking-[-0.015em] whitespace-nowrap opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 ${selected ? 'text-acc-strong' : 'text-white'}`}
      >
        {agent.name}
      </span>
    </button>
  );
}
