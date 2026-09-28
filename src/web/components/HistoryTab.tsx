import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentEvent, AgentSummary } from '../../shared/types';
import { api } from '../lib/api';
import { formatLongDate, localDate } from '../lib/format';
import { EventRow } from './EventRow';
import { DayTimeline } from './TodayTab';

type Days = Record<string, { runs: number; failures: number }>;

const WEEKDAYS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const monthFmt = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The grid cells of a month: leading nulls up to the first weekday, then each date. */
export function monthGrid(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: first }, () => null);
  for (let d = 1; d <= count; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);
  return cells;
}

function Calendar({ month, days, selected, today, onMonth, onPick }: {
  month: string;
  days: Days;
  selected: string;
  today: string;
  onMonth(m: string): void;
  onPick(d: string): void;
}) {
  const [y, m] = month.split('-').map(Number);
  return (
    <div className="glass p-4">
      <div className="mb-3 flex items-center justify-between">
        <button type="button" className="rounded-[9px] p-1.5 hover:bg-white/5" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Mês anterior">
          <ChevronLeft className="size-4" strokeWidth={2} />
        </button>
        <p className="font-semibold first-letter:uppercase">{monthFmt.format(Date.UTC(y, m - 1, 1))}</p>
        <button
          type="button"
          className="rounded-[9px] p-1.5 hover:bg-white/5 disabled:opacity-30"
          onClick={() => onMonth(shiftMonth(month, 1))}
          disabled={month >= today.slice(0, 7)}
          aria-label="Próximo mês"
        >
          <ChevronRight className="size-4" strokeWidth={2} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAYS.map((w, i) => (
          <span key={i} className="eyebrow py-1">
            {w}
          </span>
        ))}
        {monthGrid(month).map((d, i) => {
          if (!d) return <span key={i} />;
          const info = days[d];
          const isSel = d === selected;
          const future = d > today;
          return (
            <button
              key={d}
              type="button"
              disabled={future}
              onClick={() => onPick(d)}
              aria-pressed={isSel}
              aria-label={`${d}${info ? `, ${info.runs} execuções` : ''}`}
              className={`relative flex aspect-square flex-col items-center justify-center rounded-[9px] text-sm transition-colors
                ${isSel ? 'border border-acc-40 bg-acc-faint text-white' : 'hover:bg-white/5'}
                ${info ? 'text-white' : 'text-white/40'} disabled:opacity-20`}
            >
              {Number(d.slice(8))}
              {info && <span aria-hidden className={`absolute bottom-1 size-1 rounded-full ${info.failures ? 'bg-err' : 'bg-acc'}`} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function HistoryTab({ agent }: { agent: AgentSummary }) {
  const today = localDate(Date.now());
  const [month, setMonth] = useState(today.slice(0, 7));
  const [days, setDays] = useState<Days>({});
  const [selected, setSelected] = useState(today);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<AgentEvent[] | null>(null);
  const [daysError, setDaysError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDaysError(null);
    api
      .days(agent.slug, month)
      .then((d) => alive && setDays(d))
      .catch((e: Error) => {
        if (!alive) return;
        // An empty calendar would read as "nothing ran this month"; say it failed instead.
        setDays({});
        setDaysError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [agent.slug, month]);

  useEffect(() => {
    const term = q.trim();
    setSearchError(null);
    if (term.length < 2) {
      setHits(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api
        .search(agent.slug, selected, term)
        .then((ev) => alive && setHits(ev))
        .catch((e: Error) => alive && setSearchError(e.message));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [agent.slug, selected, q]);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_1fr]">
      <div className="flex flex-col gap-3">
        <Calendar month={month} days={days} selected={selected} today={today} onMonth={setMonth} onPick={setSelected} />
        {daysError && (
          <p role="alert" className="text-sm text-err">
            Não foi possível marcar os dias com atividade ({daysError}).
          </p>
        )}
        <label className="glass flex items-center gap-2 px-3 py-2">
          <Search className="size-4 text-white/40" strokeWidth={2} aria-hidden />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar nos eventos do dia"
            aria-label="Buscar nos eventos do dia"
            className="w-full bg-transparent text-sm outline-none placeholder:text-white/30"
          />
        </label>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <h3 className="text-lg font-bold first-letter:uppercase tracking-[-0.015em]">{formatLongDate(selected)}</h3>
        {searchError && (
          <p role="alert" className="text-sm text-err">
            A busca falhou ({searchError}).
          </p>
        )}
        {hits ? (
          <div className="glass px-1 py-2">
            <p className="meta px-3 pb-2">
              {hits.length} {hits.length === 1 ? 'evento encontrado' : 'eventos encontrados'}
            </p>
            <ul className="flex flex-col">
              {hits.map((e) => (
                <EventRow key={e.id} event={e} />
              ))}
            </ul>
          </div>
        ) : (
          <DayTimeline agent={agent} date={selected} live={selected === today} />
        )}
      </div>
    </div>
  );
}
