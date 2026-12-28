import type { BacklogRequest, BoardTask, MessageAuthor, RequestStatus, TaskStatus } from '../../shared/types';

/** Status as the owner reads it. Colour only for semantic states; the accent marks what is moving. */
export const REQUEST_STATUS: Record<RequestStatus, { label: string; cls: string }> = {
  new: { label: 'na fila da equipe', cls: 'text-white/60' },
  refining: { label: 'sendo detalhado', cls: 'text-acc' },
  needs_input: { label: 'esperando você', cls: 'text-acc' },
  refined: { label: 'virou tarefas', cls: 'text-ok' },
  failed: { label: 'falhou', cls: 'text-err' },
  cancelled: { label: 'cancelado', cls: 'text-white/40' },
};

export const AUTHOR: Record<MessageAuthor, string> = {
  owner: 'Você',
  tasks: 'Tasks',
  'tech-lead': 'Tech-lead',
  system: 'Sistema',
};

export const AREA_LABEL: Record<string, string> = {
  'front-end': 'Front-end',
  'back-end': 'Back-end',
  cloud: 'Cloud',
};

/** The agent that works a task's area, shown as a chip on the card. Mirrors agent-team's specialists. */
export const AREA_AGENT: Record<string, { label: string; icon: string }> = {
  'front-end': { label: 'Front-end', icon: 'layout-template' },
  'back-end': { label: 'Back-end', icon: 'server' },
  cloud: { label: 'Cloud', icon: 'cloud' },
};

/** Where a task came from, when not a plain owner request: shown as a chip. */
export const SOURCE_AGENT: Record<string, { label: string; icon: string }> = {
  security: { label: 'Segurança', icon: 'shield' },
  architect: { label: 'Arquiteto', icon: 'workflow' },
};

/** Short state label for a card resting in blocked/split. */
export const STATUS_LABEL: Record<string, string> = {
  blocked: 'Bloqueada',
  split: 'Dividida',
};

export type DesignKind = 'link' | 'file' | 'folder' | 'path';

/** A link or a path on the team's PC: what the form accepts typed (uploads come from the buttons). */
export const isTypedDesignRef = (text: string) => /^https?:\/\/\S+$/i.test(text) || /^([A-Za-z]:[\\/]|\\\\|\/)/.test(text);

/** How a design reference reads: a link, a file or folder sent from the form, or a path on the team's PC. */
export function describeDesign(ref: string): { kind: DesignKind; label: string } {
  if (/^https?:\/\//i.test(ref)) {
    try {
      const url = new URL(ref);
      const figma = /(^|\.)figma\.com$/.test(url.hostname);
      const name = figma ? decodeURIComponent(url.pathname.split('/')[3] ?? '').replace(/-/g, ' ') : '';
      return { kind: 'link', label: figma ? `Figma${name ? ` · ${name}` : ''}` : `${url.hostname}${url.pathname}` };
    } catch {
      return { kind: 'link', label: ref };
    }
  }
  if (ref.startsWith('hub:')) return ref.endsWith('/') ? { kind: 'folder', label: 'pasta enviada' } : { kind: 'file', label: ref.split('/').pop() ?? ref };
  return { kind: 'path', label: ref };
}

/** Widths typed as "1440x900, 390x844". */
export const parseViewports = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

export interface BoardColumn {
  key: string;
  title: string;
  tasks: BoardTask[];
}

const COLUMNS: { key: string; title: string; statuses: TaskStatus[] }[] = [
  { key: 'backlog', title: 'Backlog', statuses: ['backlog'] },
  { key: 'todo', title: 'A fazer', statuses: ['todo'] },
  { key: 'developing', title: 'Em desenvolvimento', statuses: ['developing'] },
  { key: 'testing', title: 'Em testes', statuses: ['testing'] },
  { key: 'deploy', title: 'Deploy', statuses: ['deploy'] },
  { key: 'done', title: 'Finalizados', statuses: ['done', 'split'] },
];

/**
 * The six pipeline columns, in order. Backlog is ordered as the team takes it
 * (priority, then id); the rest newest first. Blocked tasks are not a column —
 * they surface in `blockedTasks`, since the owner acts on them apart.
 */
export function boardColumns(tasks: BoardTask[]): BoardColumn[] {
  return COLUMNS.map(({ key, title, statuses }) => {
    const list = tasks.filter((t) => (statuses as readonly string[]).includes(t.status));
    list.sort(key === 'backlog' ? (a, b) => a.priority - b.priority || a.id.localeCompare(b.id) : (a, b) => b.updatedAt - a.updatedAt);
    return { key, title, tasks: list };
  });
}

/** Tasks the team stopped on, newest first: shown above the board for the owner to act on. */
export function blockedTasks(tasks: BoardTask[]): BoardTask[] {
  return tasks.filter((t) => t.status === 'blocked').sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Keeps a list current with a pushed item: replaces by id, or adds it on top. Older pushes lose. */
export function upsert<T extends { id: string; updatedAt: number }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [item, ...list];
  if (list[i].updatedAt > item.updatedAt) return list;
  const next = list.slice();
  next[i] = item;
  return next;
}

/** Waiting for the owner first, then what is open, then the finished ones; newest first inside each. */
export function sortRequests(requests: BacklogRequest[]): BacklogRequest[] {
  const rank = (s: RequestStatus) => (s === 'needs_input' ? 0 : s === 'new' || s === 'refining' ? 1 : 2);
  return requests.slice().sort((a, b) => rank(a.status) - rank(b.status) || b.createdAt - a.createdAt);
}
