import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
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

type AgentsOverview = Loadable<AgentSummary[]> & { replace(agent: AgentSummary): void };
const Overview = createContext<AgentsOverview | null>(null);

export function AgentsOverviewProvider({ children }: { children: ReactNode }) {
  const overview = useAgentsState(true);
  return createElement(Overview.Provider, { value: overview }, children);
}

export function useAgents(): AgentsOverview {
  const shared = useContext(Overview);
  const standalone = useAgentsState(shared === null);
  return shared ?? standalone;
}

function useAgentsState(active: boolean): AgentsOverview {
  const [state, setState] = useState<Loadable<AgentSummary[]>>({ data: [], error: null, loading: true });

  const latest = useRef(0);
  const recentPushes = useRef(new Map<string, AgentSummary>());
  const load = useCallback(() => {
    const replay = recentPushes.current = new Map<string, AgentSummary>();
    const id = ++latest.current;
    api
      .agents()
      .then((data) => {
        if (id !== latest.current) return;
        const merged = new Map(data.map((agent) => [agent.id, agent]));
        for (const [key, agent] of replay) {
          if (!merged.has(key) || merged.get(key)!.asOf <= agent.asOf) merged.set(key, agent);
        }
        setState({ data: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)), error: null, loading: false });
      })
      .catch((e: Error) => { if (id === latest.current) setState((s) => ({ ...s, error: e.message, loading: false })); })
      .finally(() => { if (replay === recentPushes.current) replay.clear(); });
  }, []);

  useEffect(() => {
    if (!active) return;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => { ++latest.current; clearInterval(t); };
  }, [active, load]);

  const replace = useCallback((agent: AgentSummary) => {
    const pending = recentPushes.current.get(agent.id);
    if (!pending || pending.asOf <= agent.asOf) recentPushes.current.set(agent.id, agent);
    setState((s) => {
      const current = s.data.find((a) => a.id === agent.id);
      if (current && current.asOf > agent.asOf) return s;
      const data = current ? s.data.map((a) => (a.id === agent.id ? agent : a)) : [...s.data, agent].sort((a, b) => a.name.localeCompare(b.name));
      return { ...s, data };
    });
  }, []);

  useFleetSignal((s) => {
    if (!active) return;
    if (s.kind === 'agent') replace(s.agent);
    else if (s.kind === 'agent-removed') {
      recentPushes.current.delete(s.id);
      setState((st) => ({ ...st, data: st.data.filter((a) => a.id !== s.id) }));
    } else if (s.kind === 'resync') load();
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
    else if (s.kind === 'agent-removed' && s.slug === slug) load();
    else if (s.kind === 'resync') load();
  });

  return { ...state, replace };
}
