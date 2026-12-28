import type { HubEvent } from '../infra/hub.ts';

// Turns the Agent SDK message stream into hub events. Kept structural (plain
// objects, no SDK types) so it can be tested with hand-written messages.

interface ContentBlock {
  type: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  is_error?: boolean;
  content?: unknown;
}

/** Token counts of one API response, as the Messages API reports them. */
export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number };
}

export interface StreamMessage {
  type: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  message?: { id?: string; model?: string; usage?: Usage; content?: ContentBlock[] | string };
  total_cost_usd?: number;
  /** Set on an assistant message the API refused (billing_error, authentication_failed…). */
  error?: string;
  num_turns?: number;
  result?: string;
}

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function shortPath(path: unknown, cwd: string): string {
  if (typeof path !== 'string') return '';
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const p = norm(path);
  const root = norm(cwd);
  if (p.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return p.slice(root.length + 1);
  return p.split('/').filter(Boolean).slice(-3).join('/');
}

export function describeTool(tool: string, input: Record<string, unknown> = {}, cwd = ''): string {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  let detail = '';
  if (['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) detail = shortPath(input.file_path ?? input.notebook_path, cwd);
  else if (tool === 'Grep') detail = [str('pattern'), shortPath(input.path, cwd)].filter(Boolean).join(' em ');
  else if (tool === 'Glob') detail = str('pattern');
  else if (tool === 'Bash') detail = str('description') || str('command');
  else if (tool === 'Agent' || tool === 'Task') detail = [str('subagent_type'), str('description')].filter(Boolean).join(': ');
  else if (tool === 'WebFetch') detail = str('url');
  return oneLine(detail ? `${tool} ${detail}` : tool, 200);
}

/** Events for one SDK message; most messages (status, progress, hooks) produce none. */
export function toEvents(msg: StreamMessage, cwd: string): HubEvent[] {
  const inSub = Boolean(msg.parent_tool_use_id);
  const prefix = inSub ? '↳ ' : '';
  const content = msg.message?.content;
  const blocks = Array.isArray(content) ? content : [];

  if (msg.type === 'assistant' && msg.error) {
    const text = blocks.find((b) => b.type === 'text')?.text ?? '';
    return [{ type: 'error', level: 'error', message: `API recusou (${msg.error}): ${oneLine(text, 300)}` }];
  }

  if (msg.type === 'assistant') {
    return blocks.flatMap((b): HubEvent[] => {
      if (b.type === 'tool_use' && b.name) {
        return [{ type: 'tool_call', message: `${prefix}${describeTool(b.name, b.input, cwd)}`, payload: { tool: b.name, input: b.input, subagent: inSub } }];
      }
      // Only the main thread's prose is worth a line; subagent chatter stays in the transcript.
      if (b.type === 'text' && b.text?.trim() && !inSub) {
        return [{ type: 'message', message: oneLine(b.text, 500), payload: b.text.length > 500 ? { text: b.text } : undefined }];
      }
      return [];
    });
  }

  if (msg.type === 'user') {
    return blocks
      .filter((b) => b.type === 'tool_result' && b.is_error)
      .map((b) => ({
        type: 'error' as const,
        level: 'warn' as const,
        message: `${prefix}Ferramenta falhou: ${oneLine(typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? ''), 300)}`,
      }));
  }

  if (msg.type === 'result') {
    const ok = msg.subtype === 'success';
    return [
      {
        type: ok ? 'state' : 'error',
        level: ok ? 'info' : 'error',
        message: ok ? `Concluído em ${msg.num_turns ?? '?'} turnos` : `Encerrado: ${msg.subtype}`,
        payload: { subtype: msg.subtype, cost_usd: msg.total_cost_usd, turns: msg.num_turns },
      },
    ];
  }

  return [];
}

/**
 * Collects events and sends them in batches: one HTTP call per event would
 * slow the agent and flood the hub. Flushes on size, on a timer, and on close.
 */
export class EventBuffer {
  private queue: HubEvent[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly flushFn: (events: HubEvent[]) => Promise<void>,
    private readonly maxSize = 50,
    intervalMs = 1_500,
  ) {
    if (intervalMs > 0) this.timer = setInterval(() => void this.flush(), intervalMs);
  }

  push(...events: HubEvent[]): void {
    this.queue.push(...events.map((e) => ({ ts: Date.now(), ...e })));
    if (this.queue.length >= this.maxSize) void this.flush();
  }

  async flush(): Promise<void> {
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    await this.flushFn(batch);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }
}
