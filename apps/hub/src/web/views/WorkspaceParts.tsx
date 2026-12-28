import { Bot, Radio, Search, UserRound, X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { AgentPresence, ChatAuthorKind } from '../../shared/types';
import { iconOf } from '../components/AgentIcon';
import './workspace.css';

/** Agent-configured artwork wins; the fallback hue is stable across views. */
export function Avatar({ agent, kind = 'agent', name }: { agent?: AgentPresence; kind?: ChatAuthorKind; name: string }) {
  const Icon = agent ? iconOf(agent) : kind === 'human' ? UserRound : kind === 'system' ? Radio : Bot;
  const hue = [...name].reduce((seed, c) => seed + c.charCodeAt(0), 0) % 3;
  return (
    <span aria-hidden className="nw-avatar" data-hue={kind === 'human' ? 3 : hue}>
      <Icon className="size-[1.12rem]" strokeWidth={1.8} />
    </span>
  );
}

export function SearchField({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  return (
    <label className="nw-search">
      <Search aria-hidden className="size-4 shrink-0" />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function LoadingRows({ label }: { label: string }) {
  return (
    <div className="nw-skeleton" role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden /><div aria-hidden /><div aria-hidden />
    </div>
  );
}

/** Use native dialog focus containment and Escape, not another focus trap. */
export function Sheet({ title, children, onClose, locked = false, variant }: {
  title: string; children: ReactNode; onClose(): void; locked?: boolean; variant?: "attachment";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={label} className={variant === "attachment" ? "nw-sheet nw-attachment-sheet" : "nw-sheet"} onCancel={(e) => {
      e.preventDefault();
      if (!locked) onClose();
    }}>
      <header className="nw-heading">
        <h2 id={label}>{title}</h2>
        <button type="button" className="nw-control" disabled={locked} onClick={onClose} aria-label="Fechar">
          <X className="size-4" aria-hidden />
        </button>
      </header>
      {children}
    </dialog>
  );
}
