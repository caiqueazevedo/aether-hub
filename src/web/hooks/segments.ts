import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Segment } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

interface SegmentsState {
  data: Segment[];
  error: string | null;
  loading: boolean;
}

/** Segments, kept in sync by the `segments` push that follows every create, edit or delete. */
type SegmentsOverview = SegmentsState & { reload(): void };
const Overview = createContext<SegmentsOverview | null>(null);

export function SegmentsOverviewProvider({ children }: { children: ReactNode }) {
  const overview = useSegmentsState(true);
  return createElement(Overview.Provider, { value: overview }, children);
}

export function useSegments(): SegmentsOverview {
  const shared = useContext(Overview);
  const standalone = useSegmentsState(shared === null);
  return shared ?? standalone;
}

function useSegmentsState(active: boolean): SegmentsOverview {
  const [state, setState] = useState<SegmentsState>({ data: [], error: null, loading: true });

  const latest = useRef(0);
  const load = useCallback(() => {
    const id = ++latest.current;
    api
      .segments()
      .then((data) => { if (id === latest.current) setState({ data, error: null, loading: false }); })
      .catch((e: Error) => { if (id === latest.current) setState((s) => ({ ...s, error: e.message, loading: false })); });
  }, []);

  useEffect(() => {
    if (!active) return;
    load();
    return () => { ++latest.current; };
  }, [active, load]);

  useFleetSignal((s) => {
    if (!active) return;
    if (s.kind === 'segments') { ++latest.current; setState({ data: s.segments, error: null, loading: false }); }
    else if (s.kind === 'resync') load();
  });

  return { ...state, reload: load };
}
