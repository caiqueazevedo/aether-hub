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

export interface BoardColumn {
  key: string;
  title: string;
  tasks: BoardTask[];
}

const COLUMNS: { key: string; title: string; statuses: TaskStatus[] }[] = [
  { key: 'backlog', title: 'Backlog', statuses: ['backlog'] },
  { key: 'in_progress', title: 'Em andamento', statuses: ['in_progress'] },
  { key: 'blocked', title: 'Bloqueadas', statuses: ['blocked'] },
  { key: 'done', title: 'Concluídas', statuses: ['done', 'split'] },
];

/** Backlog in the order the team takes it (priority, then id); the rest newest first. */
export function boardColumns(tasks: BoardTask[]): BoardColumn[] {
  return COLUMNS.map(({ key, title, statuses }) => {
    const list = tasks.filter((t) => statuses.includes(t.status));
    list.sort(key === 'backlog' ? (a, b) => a.priority - b.priority || a.id.localeCompare(b.id) : (a, b) => b.updatedAt - a.updatedAt);
    return { key, title, tasks: list };
  });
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
