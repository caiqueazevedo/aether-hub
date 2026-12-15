import { useRef, type ReactNode } from 'react';
import { Route, Routes, useNavigate } from 'react-router';
import type { AgentSummary } from '../shared/types';
import { Sidebar } from './components/Sidebar';
import { Toaster } from './components/Toaster';
import { useAgents } from './hooks/agents';
import { FleetSocketProvider, useFleetSignal, useFleetSocket } from './hooks/fleet-socket';
import { useSegments } from './hooks/segments';
import { ToastProvider, useToast } from './hooks/toasts';
import { AgentView } from './views/AgentView';
import { BacklogView } from './views/BacklogView';
import { BoardView } from './views/BoardView';
import { ChatView } from './views/ChatView';
import { ConnectionsView } from './views/ConnectionsView';
import { CockpitView } from './views/CockpitView';
import { RequestView } from './views/RequestView';
import { SegmentsView } from './views/SegmentsView';
import { SegmentView } from './views/SegmentView';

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
function Page({ children }: { children: ReactNode }) {
  return <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-8">{children}</div>;
}

function Shell() {
  const { connected } = useFleetSocket();
  const agents = useAgents();
  const segments = useSegments();
  useFailureToasts(agents.data);

  return (
    <div className="flex min-h-screen">
      <Sidebar segments={segments.data} agents={agents.data} connected={connected} />
      <main className="min-w-0 flex-1">
        <Routes>
          <Route path="/" element={<Page><CockpitView /></Page>} />
          <Route path="/execucao" element={<Page><CockpitView tab="execucao" /></Page>} />
          <Route path="/segmentos" element={<Page><SegmentsView /></Page>} />
          <Route path="/s/:segment" element={<SegmentView />} />
          <Route path="/agents/:slug" element={<Page><AgentView /></Page>} />
          <Route path="/backlog" element={<Page><BacklogView /></Page>} />
          <Route path="/backlog/:id" element={<Page><RequestView /></Page>} />
          <Route path="/board" element={<Page><BoardView /></Page>} />
          <Route path="/chat" element={<Page><ChatView /></Page>} />
          <Route path="/conexoes" element={<Page><ConnectionsView /></Page>} />
          <Route path="*" element={<Page><p className="meta">Página não encontrada.</p></Page>} />
        </Routes>
      </main>
      <Toaster />
    </div>
  );
}

export function App() {
  return (
    <FleetSocketProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </FleetSocketProvider>
  );
}
