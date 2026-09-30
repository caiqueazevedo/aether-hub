import { Link, NavLink, Route, Routes } from 'react-router';
import { FleetSocketProvider, useFleetSocket } from './hooks/fleet-socket';
import { AgentView } from './views/AgentView';
import { BacklogView } from './views/BacklogView';
import { BoardView } from './views/BoardView';
import { RequestView } from './views/RequestView';
import { SegmentsView } from './views/SegmentsView';
import { SegmentView } from './views/SegmentView';

function ConnectionBadge() {
  const { connected } = useFleetSocket();
  return (
    <span className="meta inline-flex items-center gap-2" title={connected ? 'Recebendo em tempo real' : 'Reconectando…'}>
      <span aria-hidden className={`size-2 rounded-full ${connected ? 'bg-ok' : 'bg-err'}`} />
      {connected ? 'ao vivo' : 'reconectando'}
    </span>
  );
}

const navClass = ({ isActive }: { isActive: boolean }) => `text-sm transition-colors ${isActive ? 'text-white' : 'text-white/60 hover:text-white'}`;

export function App() {
  return (
    <FleetSocketProvider>
      <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-8 px-4 py-6 sm:px-8">
        <header className="flex items-center justify-between">
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
            <Link to="/" className="text-2xl font-light tracking-[-0.04em]">
              Agent Hub
            </Link>
            <nav aria-label="Equipe" className="flex gap-4">
              <NavLink to="/backlog" className={navClass}>
                Backlog
              </NavLink>
              <NavLink to="/board" className={navClass}>
                Quadro
              </NavLink>
            </nav>
          </div>
          <ConnectionBadge />
        </header>
        <main>
          <Routes>
            <Route path="/" element={<SegmentsView />} />
            <Route path="/s/:segment" element={<SegmentView />} />
            <Route path="/agents/:slug" element={<AgentView />} />
            <Route path="/backlog" element={<BacklogView />} />
            <Route path="/backlog/:id" element={<RequestView />} />
            <Route path="/board" element={<BoardView />} />
            <Route path="*" element={<p className="meta">Página não encontrada.</p>} />
          </Routes>
        </main>
      </div>
    </FleetSocketProvider>
  );
}
