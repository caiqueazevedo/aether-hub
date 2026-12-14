import type { ChatMessage } from '../../shared/types';

export function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export type TextPart = { kind: 'text'; text: string } | { kind: 'mention'; slug: string };

/** Splits a message so the mentions that resolved to an agent can be highlighted. */
export function splitMentions(text: string, mentions: string[]): TextPart[] {
  if (!mentions.length) return [{ kind: 'text', text }];
  const known = new Set(mentions);
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(/@([a-z0-9][a-z0-9-]{1,48})\b/gi)) {
    const slug = m[1].toLowerCase();
    if (!known.has(slug)) continue;
    if (m.index > last) parts.push({ kind: 'text', text: text.slice(last, m.index) });
    parts.push({ kind: 'mention', slug });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

export function hubOrigin(): string {
  return typeof location === 'undefined' ? 'http://localhost:5178' : location.origin;
}

export function mcpCommand(origin: string, token: string): string {
  return `claude mcp add --scope user --transport http agent-hub ${origin}/ingest/mcp --header "Authorization: Bearer ${token}"`;
}

export function listenerCommand(origin: string, token: string, agent: string): string {
  return `node scripts/chat-listener.mjs --hub ${origin} --token ${token} --agent ${agent}`;
}
