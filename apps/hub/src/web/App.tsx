import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { Menu, X } from 'lucide-react';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import type { AgentSummary } from '../shared/types';
import { Sidebar } from './components/Sidebar';
import { AccessibilityButton, AccessibilityProvider } from './components/Accessibility';
import { NotificationProvider, NotificationBell } from './components/Notifications';
import './shell.css';
import { Toaster } from './components/Toaster';
import { AgentsOverviewProvider, useAgents } from './hooks/agents';
import { FleetSocketProvider, useFleetSignal, useFleetSocket } from './hooks/fleet-socket';
import { SegmentsOverviewProvider, useSegments } from './hooks/segments';
import { ToastProvider, useToast } from './hooks/toasts';
const AgentView = lazy(() => import('./views/AgentView').then((module) => ({ default: module.AgentView })));
const AuditsView = lazy(() => import('./views/AuditsView').then((module) => ({ default: module.AuditsView })));
const AuditReportView = lazy(() => import('./views/AuditReportView').then((module) => ({ default: module.AuditReportView })));
const BacklogView = lazy(() => import('./views/BacklogView').then((module) => ({ default: module.BacklogView })));
const BoardView = lazy(() => import('./views/BoardView').then((module) => ({ default: module.BoardView })));
const ChatView = lazy(() => import('./views/ChatView').then((module) => ({ default: module.ChatView })));
const ConnectionsView = lazy(() => import('./views/ConnectionsView').then((module) => ({ default: module.ConnectionsView })));
const CockpitView = lazy(() => import('./views/CockpitView').then((module) => ({ default: module.CockpitView })));
const RequestView = lazy(() => import('./views/RequestView').then((module) => ({ default: module.RequestView })));
const SegmentsView = lazy(() => import('./views/SegmentsView').then((module) => ({ default: module.SegmentsView })));
const SiteSalesView = lazy(() => import('./views/SiteSalesView').then((module) => ({ default: module.SiteSalesView })));
const SegmentView = lazy(() => import('./views/SegmentView').then((module) => ({ default: module.SegmentView })));

/** Toasts for what happens in the fleet without a click here: a run that fails. */
function useFailureToasts(agents: AgentSummary[]) {
  const toast = useToast();
  const navigate = useNavigate();
  const seen = useRef(new Set<string>());
  useFleetSignal((s) => {
    if (s.kind !== 'events' || s.run.status !== 'failed' || seen.current.has(s.run.id)) return;
    seen.current.add(s.run.id);
    const agent = agents.find((a) => a.slug === s.agentSlug);
    const error = [...s.events].reverse().find((e) => e.level === 'error');
    toast({
      tone: 'error',
      title: 'Falhou',
      subject: agent?.name ?? s.agentSlug,
      chips: ['run', agent?.project ?? ''].filter(Boolean),
      detail: error?.message || s.run.summary || s.run.title || undefined,
      action: { label: 'Ver agente', run: () => navigate(`/agents/${s.agentSlug}`) },
    });
  });
}

/** The padded column every screen but the segment graph sits in. */
function Page({ children, full = false }: { children: ReactNode; full?: boolean }) {
  return <div className={`ah-page mx-auto w-full ${full ? 'max-w-[1800px]' : 'max-w-7xl'}`}>{children}</div>;
}

function RouteLoading() {
  return <div className="ah-page" role="status">
    <span className="sr-only">Carregando página</span>
    <div className="ah-skeleton ah-skeleton-title" aria-hidden="true" />
    <div className="ah-skeleton ah-skeleton-body" aria-hidden="true" />
  </div>;
}

class RouteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="ah-page">
      <p role="alert">Não foi possível abrir esta página.</p>
      <button className="mt-3 rounded-lg border border-white/20 px-3 py-2 text-sm" onClick={() => window.location.reload()}>Recarregar página</button>
    </div>;
  }
}

const routeLabel: Record<string, string> = {
  '/': 'Cockpit', '/execucao': 'Execução', '/segmentos': 'Segmentos', '/s': 'Segmento',
  '/agents': 'Agente', '/backlog': 'Backlog', '/board': 'Quadro', '/chat': 'Chat', '/conexoes': 'Conexões', '/auditoria': 'Auditoria', '/vendas': 'Vendas',
};

function Shell() {
  const { connected } = useFleetSocket();
  const { pathname } = useLocation();
  const menu = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const desktop = typeof matchMedia === 'function' ? matchMedia('(min-width: 768px)') : null;
    const closeOnDesktop = () => { if (desktop?.matches) menu.current?.close(); };
    desktop?.addEventListener?.('change', closeOnDesktop);
    return () => desktop?.removeEventListener?.('change', closeOnDesktop);
  }, []);
  const title = routeLabel[`/${pathname.split('/')[1] ?? ''}`] ?? 'Agent Hub';
  const agents = useAgents();
  const segments = useSegments();
  useFailureToasts(agents.data);

  return (
    <div className="ah-shell flex min-h-dvh">
      <a className="ah-skip" href="#main-content">Pular para o conteúdo</a>
      <Sidebar segments={segments.data} agents={agents.data} connected={connected} />
      <dialog ref={menu} className="ah-mobile-menu" aria-labelledby="ah-menu-title" onClick={(e) => {
        if (e.target === e.currentTarget) menu.current?.close();
      }}>
        <div className="ah-mobile-menu-inner">
          <div className="flex items-center justify-between border-b border-white/10 px-3">
            <span className="text-sm font-bold" id="ah-menu-title">Menu</span>
            <button type="button" autoFocus className="ah-shell-icon" onClick={() => menu.current?.close()} aria-label="Fechar menu"><X size={18} aria-hidden /></button>
          </div>
          <Sidebar mobile segments={segments.data} agents={agents.data} connected={connected} onNavigate={() => menu.current?.close()} />
        </div>
      </dialog>
      <div className="min-w-0 flex-1">
        <header className="ah-topbar">
          <button type="button" className="ah-shell-icon ah-menu-button" onClick={() => menu.current?.showModal()} aria-label="Abrir menu" aria-haspopup="dialog"><Menu size={18} aria-hidden /></button>
          <span className="ah-topbar-title"><span className="ah-topbar-prefix">Operações <span aria-hidden>/</span> </span>{title}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <AccessibilityButton />
            <NotificationBell />
          </div>
        </header>
        <main className="min-w-0" id="main-content" tabIndex={-1}>
          <RouteBoundary key={pathname}>
          <Suspense fallback={<RouteLoading />}>
          <Routes>
          <Route path="/" element={<Page><CockpitView /></Page>} />
          <Route path="/execucao" element={<Page><CockpitView tab="execucao" /></Page>} />
          <Route path="/segmentos" element={<Page><SegmentsView /></Page>} />
          <Route path="/s/:segment" element={<SegmentView />} />
          <Route path="/agents/:slug" element={<Page><AgentView /></Page>} />
          <Route path="/backlog" element={<Page><BacklogView /></Page>} />
          <Route path="/backlog/:id" element={<Page><RequestView /></Page>} />
          <Route path="/board" element={<Page full><BoardView /></Page>} />
          <Route path="/chat" element={<Page full><ChatView /></Page>} />
          <Route path="/conexoes" element={<Page><ConnectionsView /></Page>} />
          <Route path="/auditoria" element={<Page><AuditsView /></Page>} />
          <Route path="/auditoria/r/:runId" element={<Page><AuditReportView /></Page>} />
          <Route path="/vendas" element={<Page full><SiteSalesView /></Page>} />
          <Route path="/vendas/c/:id" element={<Page full><SiteSalesView /></Page>} />
          <Route path="*" element={<Page><p className="meta">Página não encontrada.</p></Page>} />
          </Routes>
          </Suspense>
          </RouteBoundary>
        </main>
      </div>
      <Toaster />
    </div>
  );
}

export function App() {
  return (
    <FleetSocketProvider>
      <ToastProvider>
        <AccessibilityProvider>
          <NotificationProvider>
            <AgentsOverviewProvider>
              <SegmentsOverviewProvider>
                <Shell />
              </SegmentsOverviewProvider>
            </AgentsOverviewProvider>
          </NotificationProvider>
        </AccessibilityProvider>
      </ToastProvider>
    </FleetSocketProvider>
  );
}
