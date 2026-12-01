import { Play, Power, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FleetService, ServiceStatus } from '../../shared/types';
import { api } from '../lib/api';
import { formatAgo, formatDuration } from '../lib/format';

/** Beyond this without a report, what a card says may be old: the supervisor (or the PC) is off. */
export const STALE_MS = 30_000;

const STATUS: Record<ServiceStatus, { label: string; dot: string }> = {
  running: { label: 'no ar', dot: 'bg-ok' },
  external: { label: 'no ar, aberto fora do Plantão', dot: 'bg-ok' },
  starting: { label: 'subindo', dot: 'bg-acc pulse-ring' },
  waiting: { label: 'esperando', dot: 'bg-acc' },
  backoff: { label: 'caiu, religando', dot: 'bg-acc pulse-ring' },
  failed: { label: 'falhou', dot: 'bg-err' },
  stopped: { label: 'parado', dot: 'border-2 border-white/30' },
};

const button =
  'inline-flex items-center gap-1.5 rounded-[9px] border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:border-white/25 hover:text-white disabled:opacity-40';

function ServiceCard({ service, now, onChange }: { service: FleetService; now: number; onChange(services: FleetService): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = now - service.reportedAt > STALE_MS;
  const status = STATUS[service.status];
  const on = service.desired === 'on';
  const up = service.status === 'running' || service.status === 'external';
  // A click is read by the supervisor on its next report; until then the card says what is coming.
  const pending = !on && service.status !== 'stopped' ? 'desligando…' : on && service.status === 'stopped' ? 'ligando…' : null;

  async function act(action: 'start' | 'stop' | 'restart') {
    if (action === 'stop' && !window.confirm(`Desligar ${service.label}? Ele fica parado até você ligar de novo, mesmo depois de reiniciar o PC.`)) return;
    setBusy(true);
    setError(null);
    try {
      onChange(await api.serviceAction(service.agentSlug, service.name, action));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`glass flex flex-col gap-3 p-4 ${service.status === 'failed' && !stale ? 'border-err/40' : ''}`} aria-label={service.label}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold tracking-[-0.015em]">{service.label}</p>
          <p className={`meta mt-1 inline-flex flex-wrap items-center gap-x-2 gap-y-1 ${stale ? 'opacity-50' : ''}`}>
            <span aria-hidden className={`size-2 rounded-full ${status.dot}`} />
            <span className="text-white/80">{status.label}</span>
            {up && service.startedAt && <span>há {formatDuration(now - service.startedAt)}</span>}
            {service.restarts > 0 && <span>{service.restarts === 1 ? '1 reinício' : `${service.restarts} reinícios`}</span>}
            {service.pid && <span>pid {service.pid}</span>}
            {pending && <span className="text-acc">{pending}</span>}
          </p>
          {stale && <p className="meta mt-1">sem sinal do Plantão {formatAgo(service.reportedAt)}: o PC ou o Plantão está desligado</p>}
          {service.lastError && service.status !== 'running' && <p className="mt-1 break-words text-sm text-err">{service.lastError}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {(!on || service.status === 'failed') && (
            <button type="button" className={button} disabled={busy} onClick={() => void act('start')}>
              <Play className="size-4" strokeWidth={2} aria-hidden /> Ligar
            </button>
          )}
          {on && service.status !== 'external' && service.status !== 'failed' && (
            <button type="button" className={button} disabled={busy} onClick={() => void act('restart')}>
              <RotateCw className="size-4" strokeWidth={2} aria-hidden /> Reiniciar
            </button>
          )}
          {on && service.stoppable && (
            <button type="button" className={`${button} text-err hover:border-err/40 hover:text-err`} disabled={busy} onClick={() => void act('stop')}>
              <Power className="size-4" strokeWidth={2} aria-hidden /> Desligar
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      )}
      {service.logTail.length > 0 && (
        <details className="group">
          <summary className="meta cursor-pointer select-none hover:text-white">Log ({service.logTail.length} linhas)</summary>
          <pre className="mt-2 max-h-72 overflow-auto rounded-[9px] border border-white/10 bg-black/40 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-white/70">
            {service.logTail.join('\n')}
          </pre>
        </details>
      )}
    </li>
  );
}

/**
 * The processes the Plantão keeps up on the PC. Control is pulled by the
 * supervisor, so a click shows as pending until its next report (≤ 5 s).
 */
export function ServicesPanel({
  services,
  onChange,
  now: fixedNow,
  stacked = false,
}: {
  services: FleetService[];
  onChange(service: FleetService): void;
  now?: number;
  /** One column whatever the screen: the panel is narrow (the graph's side panel). */
  stacked?: boolean;
}) {
  // A PC that went off sends nothing, so the clock, not a push, is what turns its cards stale.
  const [tick, setTick] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  const now = fixedNow ?? tick;
  if (!services.length) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="Serviços">
      <div>
        <p className="eyebrow">Serviços</p>
        <p className="meta mt-1">Ligados pelo Plantão no PC; religa o que cair.</p>
      </div>
      <ul className={`grid grid-cols-1 gap-3 ${stacked ? '' : 'lg:grid-cols-2'}`}>
        {services.map((s) => (
          <ServiceCard key={`${s.agentId}:${s.name}`} service={s} now={now} onChange={onChange} />
        ))}
      </ul>
    </section>
  );
}
