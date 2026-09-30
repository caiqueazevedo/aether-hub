import { useCallback, useEffect, useState } from 'react';
import type { Segment } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

interface SegmentsState {
  data: Segment[];
  error: string | null;
  loading: boolean;
}

/** Segments, kept in sync by the `segments` push that follows every create, edit or delete. */
export function useSegments(): SegmentsState & { reload(): void } {
  const [state, setState] = useState<SegmentsState>({ data: [], error: null, loading: true });

  const load = useCallback(() => {
    api
      .segments()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'segments') setState({ data: s.segments, error: null, loading: false });
    else if (s.kind === 'resync') load();
  });

  return { ...state, reload: load };
}
