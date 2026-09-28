import { useCallback, useEffect, useState } from 'react';
import type { AgentSummary } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

/** Stale-run sweeps and heartbeat expiry are not pushed, so the list also re-reads on a slow timer. */
const REFRESH_MS = 60_000;

interface Loadable<T> {
  data: T;
  error: string | null;
  loading: boolean;
}

export function useAgents(): Loadable<AgentSummary[]> & { replace(agent: AgentSummary): void } {
  const [state, setState] = useState<Loadable<AgentSummary[]>>({ data: [], error: null, loading: true });

  const load = useCallback(() => {
    api
      .agents()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const replace = useCallback((agent: AgentSummary) => {
    setState((s) => {
      const current = s.data.find((a) => a.id === agent.id);
      if (current && current.asOf > agent.asOf) return s;
      const data = current ? s.data.map((a) => (a.id === agent.id ? agent : a)) : [...s.data, agent].sort((a, b) => a.name.localeCompare(b.name));
      return { ...s, data };
    });
  }, []);

  useFleetSignal((s) => {
    if (s.kind === 'agent') replace(s.agent);
    else if (s.kind === 'resync') load();
  });

  return { ...state, replace };
}

export function useAgent(slug: string): Loadable<AgentSummary | null> & { replace(agent: AgentSummary): void } {
  const [state, setState] = useState<Loadable<AgentSummary | null>>({ data: null, error: null, loading: true });

  const load = useCallback(() => {
    api
      .agent(slug)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState({ data: null, error: e.message, loading: false }));
  }, [slug]);

  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const replace = useCallback(
    (agent: AgentSummary) => setState((s) => (s.data && s.data.asOf > agent.asOf ? s : { ...s, data: agent })),
    [],
  );

  useFleetSignal((s) => {
    if (s.kind === 'agent' && s.agent.slug === slug) replace(s.agent);
    else if (s.kind === 'resync') load();
  });

  return { ...state, replace };
}
