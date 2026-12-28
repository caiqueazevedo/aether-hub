import { AlertTriangle, Bot, ChevronRight, ScrollText } from 'lucide-react';
import { useState } from 'react';
import type { AgentEvent, EventType } from '../../shared/types';
import { formatTime, formatTokens } from '../lib/format';
import { Flag, MessageSquare, ToggleRight, Wrench, type IconComponent } from './glyphs';

const ICON: Record<EventType, IconComponent> = {
  stage: Flag,
  tool_call: Wrench,
  tool_result: Wrench,
  model_call: Bot,
  message: MessageSquare,
  log: ScrollText,
  error: AlertTriangle,
  state: ToggleRight,
};

const TYPE_LABEL: Record<EventType, string> = {
  stage: 'estágio',
  tool_call: 'ferramenta',
  tool_result: 'resultado',
  model_call: 'modelo',
  message: 'mensagem',
  log: 'log',
  error: 'erro',
  state: 'estado',
};

/** Pulls token counts out of a model_call payload when the agent sent them. */
function usageHint(event: AgentEvent): string | null {
  if (event.type !== 'model_call' || !event.payload || typeof event.payload !== 'object') return null;
  const p = event.payload as { usage?: { input_tokens?: number; output_tokens?: number } };
  if (!p.usage) return null;
  return `${formatTokens(p.usage.input_tokens ?? 0)} in · ${formatTokens(p.usage.output_tokens ?? 0)} out`;
}

export function EventRow({ event, highlight = false }: { event: AgentEvent; highlight?: boolean }) {
  const [open, setOpen] = useState(false);
  const Icon = ICON[event.type];
  const hasPayload = event.payload !== null && event.payload !== undefined;
  const isError = event.type === 'error' || event.level === 'error';
  const usage = usageHint(event);

  return (
    <li className={`ah-row ${highlight ? 'ah-row--highlight' : ''}`}>
      <button
        type="button"
        className="flex w-full items-start gap-3 text-left disabled:cursor-default"
        onClick={() => setOpen((o) => !o)}
        disabled={!hasPayload}
        aria-expanded={hasPayload ? open : undefined}
      >
        <span className="meta w-18 shrink-0 pt-0.5">{formatTime(event.ts)}</span>
        <Icon className={`mt-0.5 size-4 shrink-0 ${isError ? 'text-err' : event.type === 'stage' ? 'text-acc' : 'text-white/40'}`} strokeWidth={2} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={`wrap-anywhere text-sm ${isError ? 'text-err' : event.level === 'warn' ? 'text-white' : 'text-white/80'}`}>{event.message}</span>
          <span className="meta ml-2 text-white/30">{TYPE_LABEL[event.type]}</span>
          {usage && <span className="meta ml-2 text-white/40">{usage}</span>}
        </span>
        {hasPayload && (
          <ChevronRight className={`mt-0.5 size-4 shrink-0 text-white/30 transition-transform ${open ? 'rotate-90' : ''}`} strokeWidth={2} aria-hidden />
        )}
      </button>
      {open && hasPayload && (
        <pre className="meta mt-2 ml-21 max-h-80 overflow-auto rounded-glass-sm border border-white/10 bg-black/40 p-3 whitespace-pre-wrap wrap-anywhere text-white/70">
          {JSON.stringify(event.payload, null, 2)}
        </pre>
      )}
    </li>
  );
}
