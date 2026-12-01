import { useState } from 'react';
import type { AgentSummary } from '../../shared/types';
import { api } from '../lib/api';

const NONE = '';

/**
 * Who the agent answers to, among the agents of its segment: where the graph
 * hangs it. Optimistic like the segment picker, snapping back if refused.
 */
export function ParentPicker({ agent, agents, onChange }: { agent: AgentSummary; agents: AgentSummary[]; onChange(a: AgentSummary): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const peers = agents.filter((a) => a.segmentId === agent.segmentId && a.slug !== agent.slug);
  // A parent left behind in another segment still shows, so the select never lies about the stored value.
  const outside = agent.parentSlug && !peers.some((a) => a.slug === agent.parentSlug) ? agent.parentSlug : null;

  async function set(value: string) {
    const parent = value === NONE ? null : value;
    const before = agent;
    onChange({ ...agent, parentSlug: parent });
    setBusy(true);
    setError(null);
    try {
      onChange(await api.setParent(agent.slug, parent));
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
        Superior
        <select
          value={agent.parentSlug ?? NONE}
          onChange={(e) => void set(e.target.value)}
          disabled={busy}
          className="rounded-[9px] border border-white/10 bg-black px-2 py-1 text-sm text-white/90 outline-none focus:border-acc-40 disabled:opacity-50"
        >
          <option value={NONE}>Nenhum</option>
          {peers.map((a) => (
            <option key={a.id} value={a.slug}>
              {a.name}
            </option>
          ))}
          {outside && <option value={outside}>{outside} (outro segmento)</option>}
        </select>
      </label>
      {error && (
        <p role="alert" className="text-xs text-err">
          Não foi possível mudar o superior: {error}
        </p>
      )}
    </div>
  );
}
