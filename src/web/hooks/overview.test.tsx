import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentsOverviewProvider, useAgents } from './agents';
import { FleetSocketProvider } from './fleet-socket';
import { SegmentsOverviewProvider, useSegments } from './segments';
import type { Segment } from '../../shared/types';

class OverviewSocket {
  static instance: OverviewSocket;
  onmessage: ((message: { data: string }) => void) | null = null;
  close() {}
  constructor() { OverviewSocket.instance = this; }
}

function Consumer({ label }: { label: string }) {
  const agents = useAgents();
  const segments = useSegments();
  return <div aria-label={label}>{agents.data.length} · {segments.data.map((s) => s.name).join(', ')}</div>;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('shares overview requests and keeps a newer segment socket snapshot over a slow fetch', async () => {
  vi.stubGlobal('WebSocket', OverviewSocket);
  let respond!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { respond = resolve; });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) =>
    path === '/api/segments' ? delayed : new Response('{"agents":[]}'),
  );
  render(<FleetSocketProvider url="ws://fixture.invalid"><AgentsOverviewProvider><SegmentsOverviewProvider>
    <Consumer label="Shell" /><Consumer label="Segmentos" />
  </SegmentsOverviewProvider></AgentsOverviewProvider></FleetSocketProvider>);

  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  const fresh: Segment = { id: 's1', slug: 'fresh', name: 'Atualizado', description: '', icon: 'folder' };
  act(() => OverviewSocket.instance.onmessage?.({ data: JSON.stringify({ kind: 'segments', segments: [fresh] }) }));
  expect(screen.getByLabelText('Shell')).toHaveTextContent('Atualizado');
  await act(async () => respond(new Response('{"segments":[]}')));
  expect(screen.getByLabelText('Segmentos')).toHaveTextContent('Atualizado');
  expect(fetcher.mock.calls.map(([url]) => url).sort()).toEqual(['/api/agents', '/api/segments']);
});
