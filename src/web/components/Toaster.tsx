import { Check, Info, Radio, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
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
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const paused = hover || focus || hidden;
  const left = useRef(duration);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const handle = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', handle);
    return () => document.removeEventListener('visibilitychange', handle);
  }, []);

  useEffect(() => {
    if (!duration || paused) return;
    const start = Date.now();
    const timer = setTimeout(() => close.current(), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - start));
    };
  }, [duration, paused]);

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false); }}
      className="toast pointer-events-auto relative flex max-h-[min(40dvh,18rem)] w-full shrink-0 items-start gap-2 overflow-y-auto rounded-xl border bg-[#10121d] py-2 pr-1 pl-3 shadow-xl max-sm:not-last:hidden"
      style={{ borderColor: tone.edge, animationDuration: '160ms' }}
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
        <p className="line-clamp-2 text-sm font-semibold wrap-anywhere text-white">{toast.title}</p>
        {toast.detail && <p className="meta break-words">{toast.detail}</p>}
        {(toast.action || toast.code) && (
          <div className="mt-1.5 flex items-center justify-between gap-3">
            {toast.action ? (
              <button
                type="button"
                className="min-h-10 text-sm font-semibold hover:underline"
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
      <button type="button" aria-label="Fechar" onClick={onClose} className="inline-flex size-11 shrink-0 items-center justify-center rounded-[9px] text-white/80 hover:bg-white/5 hover:text-white">
        <X className="size-3.5" strokeWidth={2} aria-hidden />
      </button>
      {duration > 0 && (
        <span
          aria-hidden
          className="toast-bar absolute right-3.5 bottom-0 left-3.5 h-0.5 rounded-sm opacity-60"
          style={{ background: tone.color, animationDuration: `${duration}ms`, animationPlayState: paused ? 'paused' : 'running' } as CSSProperties}
        />
      )}
    </div>
  );
}

/** Keep notifications below the header and clear of the chat composer. */
export function Toaster() {
  const { toasts, dismiss } = useToastStack();
  return (
    <div className="pointer-events-none fixed top-[calc(var(--ah-header-height,54px)+env(safe-area-inset-top)+8px)] right-3 z-50 flex max-h-[60dvh] w-[360px] max-w-[calc(100vw-24px)] flex-col-reverse gap-2 overflow-y-auto">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onClose={() => dismiss(t.id)} />
      ))}
    </div>
  );
}
