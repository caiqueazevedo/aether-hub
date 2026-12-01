import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

export type ToastTone = 'success' | 'error' | 'info' | 'signal';

/** Title says the state, subject who, detail the consequence. No exclamation marks. */
export interface ToastInput {
  tone: ToastTone;
  title: string;
  subject?: string;
  chips?: string[];
  detail?: string;
  code?: string;
  action?: { label: string; run(): void };
  /** ms; 0 keeps it until closed. Defaults to 5 s, and errors stay. */
  duration?: number;
}

export interface ToastItem extends ToastInput {
  id: number;
}

/** The stack shows the newest four. */
export const MAX_TOASTS = 4;
const DEFAULT_MS = 5000;

interface Toasts {
  toasts: ToastItem[];
  toast(input: ToastInput): number;
  dismiss(id: number): void;
}

const Ctx = createContext<Toasts | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const toast = useCallback((input: ToastInput) => {
    const id = next.current++;
    const duration = input.duration ?? (input.tone === 'error' ? 0 : DEFAULT_MS);
    setToasts((list) => [...list, { ...input, duration, id }].slice(-MAX_TOASTS));
    return id;
  }, []);

  const value = useMemo(() => ({ toasts, toast, dismiss }), [toasts, toast, dismiss]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const noop = () => 0;

/**
 * Fires a toast. Outside a provider (a component tested alone) it does
 * nothing, so components can announce results without depending on the shell.
 */
export function useToast(): (input: ToastInput) => void {
  return useContext(Ctx)?.toast ?? noop;
}

export function useToastStack(): Pick<Toasts, 'toasts' | 'dismiss'> {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToastStack fora do ToastProvider');
  return ctx;
}
