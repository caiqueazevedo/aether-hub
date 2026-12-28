import { useCallback, useEffect, useState } from 'react';
import type { AuditOverview, AuditRun, AuditSite } from '../../shared/types';
import { api } from '../lib/api';
import { applyRunToSites, upsertRun } from '../lib/audits';
import { useFleetSignal } from './fleet-socket';

interface AuditsState {
  data: AuditOverview;
  error: string | null;
  loading: boolean;
}

const EMPTY: AuditOverview = { sites: [], runs: [], runners: [] };

/** Sites, recent runs and runners, kept current by the `audit` push of every queue, log line and result. */
export function useAudits() {
  const [state, setState] = useState<AuditsState>({ data: EMPTY, error: null, loading: true });

  const reload = useCallback(() => {
    api
      .audits()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, []);

  useEffect(reload, [reload]);

  const applyRun = useCallback((run: AuditRun) => {
    setState((s) => ({ ...s, data: { ...s.data, runs: upsertRun(s.data.runs, run), sites: applyRunToSites(s.data.sites, run) } }));
  }, []);

  const putSite = useCallback((site: AuditSite) => {
    setState((s) => ({ ...s, data: { ...s.data, sites: [...s.data.sites.filter((x) => x.slug !== site.slug), site] } }));
  }, []);

  const removeSite = useCallback((slug: string) => {
    setState((s) => ({ ...s, data: { ...s.data, sites: s.data.sites.filter((x) => x.slug !== slug), runs: s.data.runs.filter((r) => r.siteSlug !== slug) } }));
  }, []);

  useFleetSignal((s) => {
    if (s.kind === 'audit') {
      if (!state.data.sites.some((site) => site.slug === s.run.siteSlug)) reload();
      else applyRun(s.run);
    } else if (s.kind === 'resync') reload();
  });

  return { ...state, reload, applyRun, putSite, removeSite };
}

/** One run with its report, refreshed while it is still open. */
export function useAuditRun(id: string) {
  const [state, setState] = useState<{ data: Awaited<ReturnType<typeof api.auditRun>> | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });

  const reload = useCallback(() => {
    api
      .auditRun(id)
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message, loading: false })));
  }, [id]);

  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    reload();
  }, [reload]);

  useFleetSignal((s) => {
    if (s.kind !== 'audit' || s.run.id !== id) return;
    if (s.run.status === 'done') reload();
    else setState((st) => (st.data ? { ...st, data: { ...st.data, run: s.run } } : st));
  });

  return { ...state, reload };
}
