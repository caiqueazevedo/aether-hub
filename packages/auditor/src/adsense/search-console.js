import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const FIELDS = {
  date: /^(?:date|data|dia|day)$/i,
  clicks: /^(?:clicks|cliques|clics)$/i,
  impressions: /^(?:impressions|impress[õo]es|impresiones)$/i,
  indexed: /^(?:indexed|indexadas|indexed pages|p[áa]ginas indexadas)$/i
};

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^﻿/, '');
  const delimiter = (source.split(/\r?\n/)[0].match(/;/g) || []).length > (source.split(/\r?\n/)[0].match(/,/g) || []).length ? ';' : ',';
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((item) => item.some((cell) => cell.trim()));
}

const toNumber = (value) => {
  const cleaned = String(value ?? '').replace(/[\s%]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
};

export function summarizeCsv(text, days = 28) {
  const [header, ...body] = parseCsv(text);
  if (!header) return {};
  const column = Object.fromEntries(Object.entries(FIELDS).map(([key, pattern]) => [key, header.findIndex((name) => pattern.test(name.trim()))]));
  if (column.date < 0) return {};
  const rows = body.map((row) => ({ date: Date.parse(row[column.date]), row })).filter((item) => !Number.isNaN(item.date)).sort((a, b) => a.date - b.date);
  if (!rows.length) return {};
  const lastDate = rows.at(-1).date;
  const windowRows = rows.filter((item) => item.date > lastDate - days * 86400000);
  const sum = (key) => (column[key] < 0 ? null : windowRows.reduce((total, item) => total + (toNumber(item.row[column[key]]) ?? 0), 0));
  return {
    clicks: sum('clicks'),
    impressions: sum('impressions'),
    indexedPages: column.indexed < 0 ? null : toNumber(rows.at(-1).row[column.indexed]),
    days: column.clicks >= 0 || column.impressions >= 0 ? windowRows.length : null,
    until: new Date(lastDate).toISOString().slice(0, 10)
  };
}

const pickNumber = (value) => (value === undefined || value === null || value === '' ? null : toNumber(value));

export async function loadSearchConsole(source) {
  if (!source) return null;
  if (typeof source === 'object') return normalize(source, 'config');
  const info = await stat(source);
  const files = info.isDirectory() ? (await readdir(source)).filter((name) => /\.(?:csv|json)$/i.test(name)).map((name) => path.join(source, name)) : [source];
  const merged = { clicks: null, impressions: null, indexedPages: null, days: null, until: null };
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const data = /\.json$/i.test(file) ? normalize(JSON.parse(text), file) : summarizeCsv(text);
    for (const key of Object.keys(merged)) if (merged[key] === null && data[key] !== null && data[key] !== undefined) merged[key] = data[key];
  }
  if (merged.clicks === null && merged.impressions === null && merged.indexedPages === null) throw new Error(`Nenhum dado de cliques, impressões ou páginas indexadas em ${source}.`);
  return { ...merged, source: path.basename(source) };
}

function normalize(data, source) {
  return {
    clicks: pickNumber(data.clicks ?? data.cliques),
    impressions: pickNumber(data.impressions ?? data.impressoes ?? data['impressões']),
    indexedPages: pickNumber(data.indexedPages ?? data.indexed ?? data.paginasIndexadas),
    days: pickNumber(data.days ?? 28),
    until: data.until ?? null,
    source
  };
}
