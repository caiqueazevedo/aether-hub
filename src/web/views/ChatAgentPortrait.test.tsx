import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentProfile } from '../../shared/agent-profile';
import { ChatAgentPortrait } from './ChatAgentPortrait';

const idle = { id: 'idle', url: '/idle.webm', name: 'idle', size: 100, type: 'video/webm' };
const typing = { ...idle, id: 'typing', url: '/typing.webm' };
const profile: AgentProfile = {
  slug: 'muse', name: 'Muse', role: '', primaryPhotoId: 'photo',
  photos: [{ ...idle, id: 'photo', url: '/muse.webp', type: 'image/webp' }],
  clips: { idle, typing }, activity: { state: 'typing', expiresAt: Date.now() + 60000, source: 'reported', live: true },
};
let visibility: (visible: boolean) => void;
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) {
      visibility = isIntersecting => callback([{ isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('animates only a visible latest avatar and uses the same uploaded portrait in older messages', () => {
  const view = render(<div>
    <div data-testid="older"><ChatAgentPortrait slug="muse" profile={profile} animate={false} /></div>
    <div data-testid="latest"><ChatAgentPortrait slug="muse" profile={profile} animate /></div>
  </div>);
  expect(view.container.querySelectorAll('video')).toHaveLength(0);
  act(() => visibility(true));
  const video = screen.getByTestId('latest').querySelector('video')!;
  expect(video).toHaveAttribute('src', '/typing.webm');
  expect(video.muted).toBe(true);
  expect(video.loop).toBe(false);
  expect(screen.getByTestId('older').querySelector('img')).toHaveAttribute('src', '/muse.webp');
  expect(screen.getByTestId('older').querySelector('video')).toBeNull();
  fireEvent.playing(video);
  expect(video).toHaveStyle({ opacity: '1' });
  act(() => visibility(false));
  expect(view.container.querySelector('video')).toBeNull();
});

it('falls back to idle when the activity expires and to the photo if the video errors', () => {
  const view = render(<ChatAgentPortrait slug="muse" animate profile={{
    ...profile, activity: { state: 'typing', expiresAt: Date.now() - 1 },
  }} />);
  act(() => visibility(true));
  const video = view.container.querySelector('video')!;
  expect(video).toHaveAttribute('src', '/idle.webm');
  fireEvent.error(video);
  expect(view.container.querySelector('video')).toBeNull();
  expect(view.container.querySelector('img')).toHaveAttribute('src', '/muse.webp');
});
