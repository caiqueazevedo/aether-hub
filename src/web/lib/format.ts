const TZ = 'America/Sao_Paulo';

const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const shortTimeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const isoDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const formatTime = (ts: number) => timeFmt.format(ts);
export const formatShortTime = (ts: number) => shortTimeFmt.format(ts);

/** `YYYY-MM-DD` of an instant in São Paulo — the key the API uses for days. */
export const localDate = (ts: number) => isoDateFmt.format(ts);

/** "segunda-feira, 28 de setembro" for a `YYYY-MM-DD`. Noon avoids any day shift. */
export const formatLongDate = (date: string) => dateFmt.format(Date.parse(`${date}T12:00:00-03:00`));

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}min`;
}

export function formatCost(usd: number): string {
  if (usd === 0) return 'US$ 0';
  if (usd < 0.01) return '< US$ 0,01';
  return `US$ ${usd.toFixed(2).replace('.', ',')}`;
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace('.', ',')}k`;
  return `${(n / 1_000_000).toFixed(1).replace('.', ',')}M`;
}

/** "há 3 min" style, for "last seen" lines. */
export function formatAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 10) return 'agora';
  if (s < 60) return `há ${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  return `há ${Math.round(h / 24)} d`;
}
