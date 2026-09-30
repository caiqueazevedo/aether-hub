import { Link, Route, Routes } from 'react-router';
import { FleetSocketProvider, useFleetSocket } from './hooks/fleet-socket';
import { AgentView } from './views/AgentView';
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

export function App() {
  return (
    <FleetSocketProvider>
      <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-8 px-4 py-6 sm:px-8">
        <header className="flex items-center justify-between">
          <Link to="/" className="text-2xl font-light tracking-[-0.04em]">
            Agent Hub
          </Link>
          <ConnectionBadge />
        </header>
        <main>
          <Routes>
            <Route path="/" element={<SegmentsView />} />
            <Route path="/s/:segment" element={<SegmentView />} />
            <Route path="/agents/:slug" element={<AgentView />} />
            <Route path="*" element={<p className="meta">Página não encontrada.</p>} />
          </Routes>
        </main>
      </div>
    </FleetSocketProvider>
  );
}
