import { useCallback, useEffect, useState } from 'react';
import type { OpsView, Portfolio } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/** The backlog's apps, replaced whole by the `portfolio` push after each sync. */
export function useCockpitPortfolio(): Loaded<Portfolio> {
  const [state, setState] = useState<Loaded<Portfolio>>({ data: null, error: null, loading: true });

  const load = useCallback(() => {
    api
      .portfolio()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'portfolio') setState({ data: s.portfolio, error: null, loading: false });
    else if (s.kind === 'resync') load();
  });

  return state;
}

/** One ops source (the night panel is `madrugada`), replaced by the `ops` push after each snapshot. */
export function useCockpitOps(source: string): Loaded<OpsView> {
  const [state, setState] = useState<Loaded<OpsView>>({ data: null, error: null, loading: true });

  const load = useCallback(() => {
    api
      .ops(source)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, [source]);

  useEffect(load, [load]);

  useFleetSignal((s) => {
    if (s.kind === 'ops' && s.ops.source === source) setState({ data: s.ops, error: null, loading: false });
    else if (s.kind === 'resync') load();
  });

  return state;
}
