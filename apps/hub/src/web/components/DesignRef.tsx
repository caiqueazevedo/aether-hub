import { FolderOpen, HardDrive, Link2, Paperclip, type LucideIcon } from 'lucide-react';
import { describeDesign, type DesignKind } from '../lib/backlog';

const ICON: Record<DesignKind, LucideIcon> = { link: Link2, file: Paperclip, folder: FolderOpen, path: HardDrive };
const HINT: Record<DesignKind, string> = { link: 'link', file: 'arquivo enviado', folder: 'pasta enviada', path: 'caminho no PC da equipe' };

/** One design reference, as the owner recognises it: a link opens; an upload shows its name; a path stays literal. */
export function DesignRef({ value, label }: { value: string; label?: string }) {
  const { kind, label: fallback } = describeDesign(value);
  const Icon = ICON[kind];
  const text = label ?? fallback;
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-sm" title={`${HINT[kind]}: ${value}`}>
      <Icon aria-hidden className="size-4 shrink-0 text-white/40" />
      {kind === 'link' ? (
        <a href={value} target="_blank" rel="noreferrer" className="min-w-0 truncate text-white/80 underline decoration-white/20 underline-offset-2 hover:text-white">
          {text}
        </a>
      ) : (
        <span className={`min-w-0 truncate text-white/80 ${kind === 'path' ? 'font-mono text-xs' : ''}`}>{text}</span>
      )}
    </span>
  );
}
