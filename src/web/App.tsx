import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router';
import { Sidebar } from './components/Sidebar';
import { FleetSocketProvider } from './hooks/fleet-socket';
import { AgentView } from './views/AgentView';
import { BacklogView } from './views/BacklogView';
import { BoardView } from './views/BoardView';
import { RequestView } from './views/RequestView';
import { SegmentsView } from './views/SegmentsView';
import { SegmentView } from './views/SegmentView';

/** The page column next to the sidebar; the segment graph is the one screen that goes full-bleed. */
function Page({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex max-w-7xl flex-col gap-8 px-4 py-7 sm:px-8">{children}</div>;
}

export function App() {
  return (
    <FleetSocketProvider>
      <div className="flex min-h-screen">
        <Sidebar />
        <main className="min-w-0 flex-1">
          <Routes>
            <Route path="/" element={<Page><SegmentsView /></Page>} />
            <Route path="/s/:segment" element={<SegmentView />} />
            <Route path="/agents/:slug" element={<Page><AgentView /></Page>} />
            <Route path="/backlog" element={<Page><BacklogView /></Page>} />
            <Route path="/backlog/:id" element={<Page><RequestView /></Page>} />
            <Route path="/board" element={<Page><BoardView /></Page>} />
            <Route path="*" element={<Page><p className="meta">Página não encontrada.</p></Page>} />
          </Routes>
        </main>
      </div>
    </FleetSocketProvider>
  );
}
