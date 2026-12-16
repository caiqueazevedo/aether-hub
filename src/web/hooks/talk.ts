import { useCallback, useEffect, useState } from 'react';
import type { AgentTalk } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

/** How often "now" moves on, so a link stops talking without a push. */
const TICK_MS = 5_000;

const key = (t: AgentTalk) => `${t.from}>${t.to}`;

/** Who talked to whom, kept current by the `talk` push of every ingest, plus a clock to age it. */
export function useTalk(): { talk: AgentTalk[]; now: number } {
  const [talk, setTalk] = useState<AgentTalk[]>([]);
  const [now, setNow] = useState(Date.now);

  const merge = useCallback((incoming: AgentTalk[]) => {
    setTalk((list) => {
      const by = new Map(list.map((t) => [key(t), t]));
      for (const t of incoming) {
        const current = by.get(key(t));
        if (!current || current.lastAt <= t.lastAt) by.set(key(t), t);
      }
      return [...by.values()];
    });
    setNow(Date.now());
  }, []);

  const load = useCallback(() => {
    api
      .talk()
      .then(merge)
      // Without the feed the graph still draws the hierarchy; nothing talks.
      .catch(() => {});
  }, [merge]);

  useEffect(() => {
    load();
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'talk') merge(s.talk);
    else if (s.kind === 'agent-removed') setTalk((list) => list.filter((t) => t.from !== s.slug && t.to !== s.slug));
    else if (s.kind === 'resync') load();
  });

  return { talk, now };
}
