import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { explainCategory } from '../core/explain.js';
import { DEFAULT_CATEGORY_WEIGHTS } from '../core/config.js';

export const REPORT_ID = /^[\w-]{1,80}$/;

export async function listReports(dir) {
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const reports = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !REPORT_ID.test(entry.name)) continue;
    try {
      const report = JSON.parse(await readFile(path.join(dir, entry.name, 'report.json'), 'utf8'));
      reports.push({ id: entry.name, url: report.url, finishedAt: report.finishedAt, score: report.overall?.score ?? null, grade: report.overall?.grade ?? '-', pages: report.pagesAudited?.length ?? 0, mode: report.mode });
    } catch {
      continue;
    }
  }
  return reports.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
}

export async function loadReport(dir, id) {
  if (!REPORT_ID.test(id)) return null;
  let report;
  try {
    report = JSON.parse(await readFile(path.join(dir, id, 'report.json'), 'utf8'));
  } catch {
    return null;
  }
  const weights = report.weights ?? DEFAULT_CATEGORY_WEIGHTS;
  for (const category of report.categories) {
    if (category.missing && category.checks.every((item) => 'toReach100' in item)) continue;
    Object.assign(category, explainCategory(category, report.categories, weights));
  }
  report.id = id;
  report.reportDir = path.join(dir, id);
  return report;
}

export async function resolveReportFile(dir, id, relative) {
  if (!REPORT_ID.test(id)) return null;
  const base = path.resolve(dir, id);
  const file = path.resolve(base, relative);
  if (!file.startsWith(base + path.sep)) return null;
  try {
    const info = await stat(file);
    return info.isFile() ? file : null;
  } catch {
    return null;
  }
}

export function fileUrl(report, absolute) {
  if (!absolute) return null;
  const relative = path.relative(report.reportDir ?? report.outputDir, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return `/relatorios/${encodeURIComponent(report.id)}/arquivos/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
}
