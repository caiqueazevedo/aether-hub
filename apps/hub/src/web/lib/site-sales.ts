import type { SalesMessage, SalesMessageAuthor, SalesPayment, SalesSale, SalesStage } from '../../shared/types';

/** Labels the site-sales admin uses, so both panels read the same. */
export const STAGE_LABELS: Record<SalesStage, string> = {
  prospected: 'Prospectado',
  demo_generated: 'Prévia gerada',
  first_message_sent: '1ª mensagem',
  demo_clicked: 'Clicou na prévia',
  conversation_opened: 'Conversando',
  negotiating: 'Negociando',
  payment_link_sent: 'Link enviado',
  paid: 'Pago',
  collecting_data: 'Coletando dados',
  in_production: 'Em produção',
  delivered: 'Entregue',
};

export const AUTHOR_NAMES: Record<SalesMessageAuthor, string> = { lead: '', bot: 'Maya', owner: 'Você' };

export const PRODUCT_NAMES: Record<SalesSale['product'], string> = { landing: 'Landing page', multi_page: 'Site multi-página', test: 'Teste (R$ 1)' };

export const PAYMENT_STATUS: Record<SalesPayment['status'], string> = {
  created: 'aguardando',
  paid: 'pago',
  settled: 'liquidado',
  canceled: 'cancelado',
  refunded: 'reembolsado',
};

export const METHOD_LABELS: Record<SalesPayment['method'], string> = { pix: 'Pix', card: 'Cartão' };

const TIME_ZONE = 'America/Sao_Paulo';
const DAY_MS = 24 * 60 * 60 * 1000;

const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit' });
const longDate = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: 'numeric', month: 'long' });
const longDateWithYear = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: 'numeric', month: 'long', year: 'numeric' });
const full = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'short' });
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

const sameDay = (a: Date, b: Date) => dayKey.format(a) === dayKey.format(b);

export const formatClock = (iso: string) => clock.format(new Date(iso));
export const formatFull = (iso: string) => full.format(new Date(iso));
export const formatBrl = (cents: number) => brl.format(cents / 100);
export const dayOf = (iso: string) => dayKey.format(new Date(iso));

/** The time in the list: the hour today, "Ontem", or the date. */
export function listTime(iso: string, now: Date): string {
  const at = new Date(iso);
  if (sameDay(at, now)) return clock.format(at);
  if (sameDay(at, new Date(now.getTime() - DAY_MS))) return 'Ontem';
  return shortDate.format(at);
}

/** The day separator in a thread: "Hoje", "Ontem", "10 de dezembro" (with the year when it is another). */
export function dayLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  if (sameDay(at, now)) return 'Hoje';
  if (sameDay(at, new Date(now.getTime() - DAY_MS))) return 'Ontem';
  return (dayKey.format(at).slice(0, 4) === dayKey.format(now).slice(0, 4) ? longDate : longDateWithYear).format(at);
}

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[1]] : [words[0] ?? '?'];
  return letters.map((w) => w.charAt(0)).join('').toUpperCase();
}

const AVATAR_TONES = 8;

/** Same hash as the site-sales admin, so a lead keeps its color in both panels. */
export function avatarTone(seed: string): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % AVATAR_TONES;
}

/**
 * The first-contact template is stored as its text followed by
 * `[Botões do template: "Ver minha prévia" (https://…), "Não quero receber mais mensagens"]`.
 */
const TEMPLATE_BUTTONS = /\n*\[Botões do template: (.*)\]\s*$/s;
const BUTTON = /"([^"]+)"(?: \(([^)]+)\))?/g;

export interface ParsedBody {
  text: string;
  template: boolean;
  buttons: { label: string; url: string | null }[];
}

export function parseBody(body: string): ParsedBody {
  const match = TEMPLATE_BUTTONS.exec(body);
  if (!match) return { text: body, template: false, buttons: [] };
  const buttons = [...(match[1] ?? '').matchAll(BUTTON)].map(([, label, url]) => ({ label: label ?? '', url: url && /^https?:\/\//.test(url) ? url : null }));
  return { text: body.replace(TEMPLATE_BUTTONS, ''), template: true, buttons };
}

/** The list's preview line: "Você: …" / "Maya: …" for our side, the text alone for the lead's. */
export function previewLine(last: { body: string; author: SalesMessageAuthor } | null): string {
  if (!last) return 'sem mensagens';
  const prefix = last.author === 'lead' ? '' : `${AUTHOR_NAMES[last.author]}: `;
  return `${prefix}${parseBody(last.body).text}`;
}

/** Messages with a day label in front of the first one of each day. */
export function groupByDay(messages: SalesMessage[], now: Date): { day: string; label: string; messages: SalesMessage[] }[] {
  const groups: { day: string; label: string; messages: SalesMessage[] }[] = [];
  for (const m of messages) {
    const day = dayOf(m.at);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.messages.push(m);
    else groups.push({ day, label: dayLabel(m.at, now), messages: [m] });
  }
  return groups;
}
