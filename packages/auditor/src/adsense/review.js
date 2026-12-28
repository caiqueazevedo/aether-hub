import { readFile } from 'node:fs/promises';

export async function loadReview(source) {
  if (!source) return new Map();
  const data = typeof source === 'object' ? source : JSON.parse(await readFile(source, 'utf8'));
  const items = Array.isArray(data) ? data : data.items ?? Object.entries(data).map(([id, value]) => (typeof value === 'string' ? { id, status: value } : { id, ...value }));
  const map = new Map();
  for (const item of items) {
    if (!item?.id) continue;
    const status = String(item.status || '').toLowerCase();
    if (!['confirmed', 'cleared', 'confirmado', 'liberado'].includes(status)) continue;
    map.set(item.id, { status: status === 'confirmado' ? 'confirmed' : status === 'liberado' ? 'cleared' : status, note: item.note || '' });
  }
  return map;
}

export function applyReview(items, decisions) {
  const pending = [];
  const confirmed = [];
  const cleared = [];
  for (const item of items) {
    const decision = decisions.get(item.id);
    if (!decision) pending.push(item);
    else if (decision.status === 'confirmed') confirmed.push({ ...item, note: decision.note });
    else cleared.push({ ...item, note: decision.note });
  }
  return { pending, confirmed, cleared };
}
