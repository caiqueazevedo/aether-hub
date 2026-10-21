import { Check, Info, Radio, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, type CSSProperties } from 'react';
import { useToastStack, type ToastItem, type ToastTone } from '../hooks/toasts';

const TONE: Record<ToastTone, { Icon: LucideIcon; color: string; edge: string; glow: string }> = {
  info: { Icon: Info, color: 'var(--acc-strong)', edge: 'var(--acc-40)', glow: 'var(--acc-glow)' },
  success: { Icon: Check, color: 'var(--ok)', edge: 'var(--ok-40)', glow: 'rgb(52 211 153 / 0.3)' },
  error: { Icon: TriangleAlert, color: 'var(--err)', edge: 'var(--err-40)', glow: 'rgb(251 113 133 / 0.3)' },
  signal: { Icon: Radio, color: 'var(--signal-cyan)', edge: 'var(--signal-cyan-40)', glow: 'var(--signal-glow)' },
};

/** Glass notice: tone edge, hex badge, eyebrow subject with chips, title, mono detail and a countdown line. */
export function Toast({ toast, onClose }: { toast: ToastItem; onClose(): void }) {
  const tone = TONE[toast.tone];
  const duration = toast.duration ?? 0;
  // Hovering pauses the countdown, so the timer keeps what is left rather than restarting.
  const left = useRef(duration);
  const since = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const close = useRef(onClose);
  close.current = onClose;

  const start = () => {
    if (!duration) return;
    since.current = Date.now();
    timer.current = setTimeout(() => close.current(), left.current);
  };
  const pause = () => {
    if (!duration) return;
    clearTimeout(timer.current);
    left.current -= Date.now() - since.current;
  };
  useEffect(() => {
    start();
    return () => clearTimeout(timer.current);
    // Started once per toast; hover drives it after that.
  }, []);

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={pause}
      onMouseLeave={start}
      className="toast pointer-events-auto relative flex w-full items-start gap-3 overflow-hidden rounded-[14px] border bg-[rgb(11_12_22/0.86)] py-3.5 pr-3 pl-3.5 backdrop-blur-[24px] backdrop-saturate-[1.4]"
      style={{ borderColor: tone.edge }}
    >
      <span
        aria-hidden
        className="relative inline-flex h-8 w-7 shrink-0 items-center justify-center"
        style={{ filter: `drop-shadow(0 0 6px ${tone.glow})` }}
      >
        <span className="absolute inset-0 [clip-path:var(--hex)]" style={{ background: tone.edge }} />
        <span className="absolute inset-[1.5px] bg-[linear-gradient(160deg,rgb(20_18_40/0.95),rgb(10_10_22/0.95))] [clip-path:var(--hex)]" />
        <tone.Icon className="relative size-3.5" strokeWidth={2} style={{ color: tone.color }} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {(toast.subject || toast.chips?.length) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {toast.subject && <span className="eyebrow min-w-0 truncate">{toast.subject}</span>}
            {toast.chips?.map((chip, i) => (
              <span
                key={`${i}:${chip}`}
                className="rounded-full border px-[7px] text-[10px] leading-4 font-semibold tracking-[0.12em] uppercase"
                style={i === 0 ? { borderColor: tone.edge, color: tone.color } : { borderColor: 'rgb(255 255 255 / 0.2)', color: 'rgb(255 255 255 / 0.6)' }}
              >
                {chip}
              </span>
            ))}
          </div>
        )}
        <p className="text-sm font-semibold text-white">{toast.title}</p>
        {toast.detail && <p className="meta break-words">{toast.detail}</p>}
        {(toast.action || toast.code) && (
          <div className="mt-1.5 flex items-center justify-between gap-3">
            {toast.action ? (
              <button
                type="button"
                className="font-mono text-xs hover:underline"
                style={{ color: tone.color }}
                onClick={() => {
                  toast.action!.run();
                  onClose();
                }}
              >
                {toast.action.label}
              </button>
            ) : (
              <span />
            )}
            {toast.code && <span className="meta text-[11px] text-white/30">{toast.code}</span>}
          </div>
        )}
      </div>
      <button type="button" aria-label="Fechar" onClick={onClose} className="rounded-[9px] p-1 text-white/40 hover:bg-white/5 hover:text-white">
        <X className="size-3.5" strokeWidth={2} aria-hidden />
      </button>
      {duration > 0 && (
        <span
          aria-hidden
          className="toast-bar absolute right-3.5 bottom-0 left-3.5 h-0.5 rounded-sm opacity-60"
          style={{ background: tone.color, animationDuration: `${duration}ms` } as CSSProperties}
        />
      )}
    </div>
  );
}

/** Fixed stack, bottom-right, newest at the bottom. */
export function Toaster() {
  const { toasts, dismiss } = useToastStack();
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[380px] max-w-[calc(100vw-32px)] flex-col gap-2">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onClose={() => dismiss(t.id)} />
      ))}
    </div>
  );
}
