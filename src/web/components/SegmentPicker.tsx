import { useState } from 'react';
import { NO_SEGMENT, type AgentSummary, type Segment } from '../../shared/types';
import { useToast } from '../hooks/toasts';
import { api } from '../lib/api';

/**
 * Moves an agent between segments. Optimistic: the page follows the choice at
 * once and snaps back, with the reason, if the server refuses.
 */
export function SegmentPicker({ agent, segments, onChange }: { agent: AgentSummary; segments: Segment[]; onChange(a: AgentSummary): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const current = segments.find((s) => s.id === agent.segmentId)?.slug ?? NO_SEGMENT;

  async function move(slug: string) {
    const target = slug === NO_SEGMENT ? null : (segments.find((s) => s.slug === slug) ?? null);
    const before = agent;
    onChange({ ...agent, segmentId: target?.id ?? null });
    setBusy(true);
    setError(null);
    try {
      onChange(await api.moveAgent(agent.slug, target?.slug ?? null));
      toast({ tone: 'success', title: 'Movido', subject: agent.name, chips: [target?.name ?? 'Sem segmento'], detail: 'agora aparece neste segmento' });
    } catch (err) {
      onChange(before);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="inline-flex items-center gap-2 text-sm text-white/60">
        Segmento
        <select
          value={current}
          onChange={(e) => void move(e.target.value)}
          disabled={busy}
          className="rounded-[9px] border border-white/10 bg-black px-2 py-1 text-sm text-white/90 outline-none focus:border-acc-40 disabled:opacity-50"
        >
          {segments.map((s) => (
            <option key={s.id} value={s.slug}>
              {s.name}
            </option>
          ))}
          <option value={NO_SEGMENT}>Sem segmento</option>
        </select>
      </label>
      {error && (
        <p role="alert" className="text-xs text-err">
          Não foi possível mover: {error}
        </p>
      )}
    </div>
  );
}
