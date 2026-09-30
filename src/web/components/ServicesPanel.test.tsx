import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FleetService } from '../../shared/types';
import { ServicesPanel } from './ServicesPanel';

const NOW = 10_000_000;

const svc = (over: Partial<FleetService> = {}): FleetService => ({
  agentId: 'a1',
  agentSlug: 'plantao',
  name: 'team',
  label: 'Equipe Aetherius',
  status: 'running',
  pid: 4242,
  startedAt: NOW - 3 * 60_000,
  restarts: 2,
  lastError: null,
  stoppable: true,
  logTail: ['fila vazia', 'P-003: virou T-004'],
  desired: 'on',
  desiredAt: 0,
  restartRequestedAt: null,
  reportedAt: NOW - 2_000,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(answer: (url: string) => FleetService) {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ service: answer(String(input)) }), { status: 200 });
  });
  return calls;
}

describe('ServicesPanel', () => {
  it('shows each service with its state, uptime, restarts and log', async () => {
    render(<ServicesPanel now={NOW} onChange={() => {}} services={[svc({ name: 'hub', label: 'Agent Hub', stoppable: false, restarts: 0 }), svc()]} />);
    const hub = screen.getByRole('listitem', { name: 'Agent Hub' });
    const team = screen.getByRole('listitem', { name: 'Equipe Aetherius' });
    expect(team).toHaveTextContent('no ar');
    expect(team).toHaveTextContent('2 reinícios');
    expect(team).toHaveTextContent('pid 4242');
    // The hub is restart-only: switching it off from the hub would leave no way back.
    expect(within(hub).queryByRole('button', { name: /Desligar/ })).not.toBeInTheDocument();
    expect(within(hub).getByRole('button', { name: /Reiniciar/ })).toBeInTheDocument();

    await userEvent.click(within(team).getByText('Log (2 linhas)'));
    expect(within(team).getByText(/P-003: virou T-004/)).toBeVisible();
  });

  it('asks before switching off, then sends the click and shows it as pending', async () => {
    const calls = serve(() => svc({ desired: 'off' }));
    const onChange = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ServicesPanel now={NOW} onChange={onChange} services={[svc()]} />);
    const off = screen.getByRole('button', { name: /Desligar/ });

    await userEvent.click(off);
    expect(calls).toHaveLength(0);
    await userEvent.click(off);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ desired: 'off' })));
    expect(calls).toEqual(['/api/services/plantao/team/stop']);
  });

  it('offers to start a failed service, and says why it failed', async () => {
    const calls = serve(() => svc());
    render(<ServicesPanel now={NOW} onChange={() => {}} services={[svc({ status: 'failed', lastError: 'saiu com codigo 1' })]} />);
    expect(screen.getByText('saiu com codigo 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reiniciar/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Ligar/ }));
    await waitFor(() => expect(calls).toEqual(['/api/services/plantao/team/start']));
  });

  it('marks what is pending until the supervisor catches up, and what is old when it went quiet', () => {
    const { rerender } = render(<ServicesPanel now={NOW} onChange={() => {}} services={[svc({ desired: 'off' })]} />);
    expect(screen.getByText('desligando…')).toBeInTheDocument();
    rerender(<ServicesPanel now={NOW} onChange={() => {}} services={[svc({ reportedAt: NOW - 5 * 60_000 })]} />);
    expect(screen.getByText(/sem sinal do Plantão/)).toBeInTheDocument();
  });

  it('renders nothing when the segment has no services', () => {
    const { container } = render(<ServicesPanel now={NOW} onChange={() => {}} services={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
