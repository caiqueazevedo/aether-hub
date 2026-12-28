import { useCallback, useEffect, useState } from 'react';
import type { FleetService } from '../../shared/types';
import { api } from '../lib/api';
import { useFleetSignal } from './fleet-socket';

interface ServicesState {
  data: FleetService[];
  error: string | null;
  loading: boolean;
}

/** Every service, kept current by the `services` push that follows each report and each click. */
export function useServices(): ServicesState & { replaceAgent(agentId: string, services: FleetService[]): void; replace(service: FleetService): void } {
  const [state, setState] = useState<ServicesState>({ data: [], error: null, loading: true });

  const load = useCallback(() => {
    api
      .services()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(load, [load]);

  const replaceAgent = useCallback((agentId: string, services: FleetService[]) => {
    setState((s) => ({ ...s, data: [...s.data.filter((x) => x.agentId !== agentId), ...services] }));
  }, []);

  const replace = useCallback((service: FleetService) => {
    setState((s) => ({ ...s, data: s.data.map((x) => (x.agentId === service.agentId && x.name === service.name ? service : x)) }));
  }, []);

  useFleetSignal((s) => {
    if (s.kind === 'services') replaceAgent(s.agentId, s.services);
    else if (s.kind === 'resync') load();
  });

  return { ...state, replaceAgent, replace };
}
