import type { AgentStatus } from '../../shared/types';

const LABEL: Record<AgentStatus, string> = { online: 'Online', working: 'Trabalhando', offline: 'Offline' };

export function StatusDot({ status, paused = false, withLabel = true }: { status: AgentStatus; paused?: boolean; withLabel?: boolean }) {
  const dot =
    status === 'working'
      ? 'bg-acc pulse-ring'
      : status === 'online'
        ? 'bg-ok'
        : 'border-2 border-white/30 bg-transparent';

  return (
    <span className="inline-flex items-center gap-2" data-status={status}>
      <span aria-hidden className={`inline-block size-2.5 rounded-full ${dot}`} />
      {withLabel && <span className="text-sm text-white/80">{LABEL[status]}</span>}
      {paused && (
        <span className="rounded-full border border-white/20 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/60">
          Pausado
        </span>
      )}
    </span>
  );
}
