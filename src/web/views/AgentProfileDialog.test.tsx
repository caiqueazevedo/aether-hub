import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentProfileDialog } from './AgentProfileDialog';
import { api } from '../lib/api';
import type { AgentProfile } from '../../shared/agent-profile';

vi.mock('../hooks/chat', () => ({ usePresence: () => ({ data: { agents: [] } }) }));
vi.mock('../hooks/fleet-socket', () => ({ useFleetSignal: vi.fn() }));
vi.mock('../lib/api', () => ({ api: { agentProfile: vi.fn(), uploadAgentProfileMedia: vi.fn(), updateAgentProfile: vi.fn() } }));
const photo = { id: 'p', url: '/p', name: 'Retrato', type: 'image/png', size: 300 };
const clip = { ...photo, id: 'v', url: '/v', type: 'video/mp4' };
const profile: AgentProfile = {
  slug: 'maya', name: 'Maya', role: 'Designer', primaryPhotoId: 'p', photos: [photo], clips: { working: clip }, activity: null,
};
beforeEach(() => { vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function open(data = profile) {
  vi.mocked(api.agentProfile).mockResolvedValue(data);
  const view = render(<AgentProfileDialog slug="maya" onClose={vi.fn()} />);
  await screen.findByText('Maya');
  return view.container;
}

it('shows a muted clip for a fresh MCP report without a chat socket, handles pause and expiry', async () => {
  const root = await open({ ...profile, activity: { state: 'working', expiresAt: Date.now() + 10000 } });
  expect(root.querySelector('video')?.muted).toBe(true);
  fireEvent.click(screen.getByLabelText('Pausar animação'));
  expect(root.querySelector('video')).toBeNull();
  fireEvent.click(screen.getByLabelText('Retomar animação'));
  expect(root.querySelector('video')).toHaveAttribute('src', '/v');
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 12000);
  fireEvent.click(screen.getByText('Editar perfil'));
  fireEvent.click(screen.getByText('Perfil'));
  expect(root.querySelector('video')).toBeNull();
  expect(screen.getByAltText('Maya')).toHaveAttribute('src', '/p');
});

it('respects reduced motion and opens the photo in a nested dialog', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const root = await open({ ...profile, activity: { state: 'working', expiresAt: Date.now() + 10000 } });
  expect(root.querySelector('video')).toBeNull();
  fireEvent.click(screen.getByLabelText(/Ampliar Retrato/));
  expect(screen.getByRole('dialog', { name: 'Retrato' })).toBeVisible();
});

it('saves profile fields and does not upload a short clip', async () => {
  const root = await open();
  fireEvent.click(screen.getByText('Editar perfil'));
  fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Maya Studio' } });
  const create = document.createElement.bind(document);
  const video = create('video');
  vi.spyOn(document, 'createElement').mockImplementation((tag) => tag === 'video' ? video : create(tag));
  Object.defineProperty(video, 'duration', { value: 4 });
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:test', revokeObjectURL: revoke }));
  const file = new File(['clip'], 'teste.mp4', { type: 'video/mp4' });
  fireEvent.change(root.querySelector('input[accept^="video"]')!, { target: { files: [file] } });
  await act(async () => { fireEvent.loadedMetadata(video); });
  expect(screen.getByRole('alert')).toHaveTextContent('5 a 10 segundos');
  expect(revoke).toHaveBeenCalledWith('blob:test');
  expect(api.uploadAgentProfileMedia).not.toHaveBeenCalled();
  vi.mocked(api.updateAgentProfile).mockResolvedValue({ ...profile, name: 'Maya Studio' });
  fireEvent.click(screen.getByText('Salvar dados'));
  await screen.findByText('Maya Studio');
  expect(api.updateAgentProfile).toHaveBeenCalledWith('maya', { name: 'Maya Studio', role: 'Designer' });
});

it('does not infer live presence or start a video from a pending decision alone', async () => {
  const root = await open({
    ...profile, clips: { waiting: clip },
    activity: { state: 'waiting', source: 'decision', live: false, expiresAt: Date.now() + 10000 },
  });
  expect(root.querySelector('video')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Aguardando você');
  expect(screen.getByText('Sem sinal')).toBeVisible();
});

it('plays the configured idle fallback without claiming a recent agent status', async () => {
  const root = await open({ ...profile, clips: { idle: clip, typing: { ...clip, id: 't', url: '/t' } } });
  expect(root.querySelector('video')).toHaveAttribute('src', '/v');
  expect(screen.getByRole('status')).toHaveTextContent('Sem atividade recente');
  expect(screen.getByRole('status')).toHaveTextContent('Vídeo padrão: Ocioso');
  fireEvent.click(screen.getByRole('button', { name: /^Ver vídeo: Digitando$/ }));
  expect(root.querySelector('video')).toHaveAttribute('src', '/t');
  expect(root.querySelector('video')).toHaveAttribute('controls');
});
