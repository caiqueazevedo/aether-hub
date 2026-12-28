import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessibilityButton, AccessibilityProvider } from './Accessibility';

const app = <AccessibilityProvider><AccessibilityButton /></AccessibilityProvider>;
const root = document.documentElement;
const key = 'ah-a11y';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function openPanel() {
  // jsdom has no native top layer; emulate only the dialog's open state.
  const dialog = screen.getByRole('dialog', { hidden: true }) as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  await userEvent.click(screen.getByRole('button', { name: 'Acessibilidade' }));
  expect(screen.getByRole('dialog', { name: 'Acessibilidade' })).toBeVisible();
}

describe('Accessibility preferences', () => {
  it('applies preferences across mounts, then clears only its own storage on reset', async () => {
    localStorage.setItem('unrelated', 'stay');
    const view = render(app);
    await openPanel();
    await userEvent.click(screen.getByRole('radio', { name: '150%' }));
    await userEvent.click(screen.getByLabelText('Alto contraste'));
    await userEvent.click(screen.getByLabelText('Reduzir movimento'));
    expect(root.dataset.ahText).toBe('150');
    expect(root.dataset.ahA11y).toBe('contrast motion');
    await userEvent.click(screen.getByRole('button', { name: 'Concluir' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    expect(root.dataset.ahText).toBeUndefined();
    render(app);
    expect(root.dataset.ahText).toBe('150');
    await openPanel();
    expect(screen.getByRole('radio', { name: '150%' })).toBeChecked();
    await userEvent.click(screen.getByText('Restaurar padrão'));
    expect(screen.getByRole('radio', { name: '100%' })).toBeChecked();
    expect(root.dataset.ahText).toBeUndefined();
    expect(root.dataset.ahA11y).toBe('');
    expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('stay');
  });

  it('rejects malformed settings, synchronizes valid flags and keeps the reading guide noninteractive', () => {
    localStorage.setItem(key, '{invalid');
    render(app);
    expect(root.dataset.ahA11y).toBe('');
    localStorage.setItem(key, JSON.stringify({ text: 480, guide: true, cursor: 'yes', readable: true, links: true, unknown: true }));
    act(() => window.dispatchEvent(new StorageEvent('storage', { key })));
    expect(root.dataset.ahText).toBeUndefined();
    expect(root.dataset.ahA11y).toBe('readable links guide');
    const guide = document.querySelector('.ah-reading-guide');
    expect(guide).toHaveAttribute('aria-hidden', 'true');
    fireEvent.focusIn(screen.getByRole('button', { name: 'Acessibilidade' }));
    expect(guide).toHaveStyle('--reading-y: 0px');
    localStorage.clear();
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
    expect(document.querySelector('.ah-reading-guide')).toBeNull();
  });

  it('continues to work when storage is blocked', async () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    render(app);
    await openPanel();
    await userEvent.click(screen.getByLabelText('Cursor maior'));
    expect(root.dataset.ahA11y).toBe('cursor');
    expect(screen.getByRole('status')).toHaveTextContent('só nesta aba');
  });
});

