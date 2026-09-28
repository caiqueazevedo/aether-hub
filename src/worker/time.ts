// Brazil dropped DST in 2019, so São Paulo is a fixed UTC-3. A fixed offset
// keeps day math free of Intl in the hot path.
const OFFSET_MS = -3 * 3_600_000;
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` in São Paulo for an instant. */
export function localDate(ts: number): string {
  return new Date(ts + OFFSET_MS).toISOString().slice(0, 10);
}

/** [start, end) epoch ms of a São Paulo calendar day. */
export function dayRange(date: string): [number, number] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`Data invalida: ${date}`);
  const start = Date.parse(`${date}T00:00:00Z`) - OFFSET_MS;
  if (Number.isNaN(start)) throw new RangeError(`Data invalida: ${date}`);
  return [start, start + DAY_MS];
}

/** [start, end) epoch ms of a São Paulo calendar month `YYYY-MM`. */
export function monthRange(month: string): [number, number] {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new RangeError(`Mes invalido: ${month}`);
  const [y, m] = month.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) - OFFSET_MS;
  const end = Date.UTC(y, m, 1) - OFFSET_MS;
  return [start, end];
}
