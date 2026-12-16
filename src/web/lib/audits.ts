import type { AdsenseAlertLevel, AdsensePhase, AdsenseVerdict, AdsenseVetoStatus, AuditAdsenseOptions, AuditCategory, AuditCheck, AuditReport, AuditRun, AuditRunStatus, AuditSite } from '../../shared/types';

export const RUN_STATUS: Record<AuditRunStatus, string> = {
  queued: 'Na fila',
  running: 'Rodando',
  done: 'Concluída',
  failed: 'Falhou',
  cancelled: 'Cancelada',
};

export const IMPACT_LABEL: Record<string, string> = { critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' };
export const EFFORT_LABEL: Record<string, string> = { low: 'Baixo', medium: 'Médio', high: 'Alto' };
export const SOURCE_LABEL: Record<string, string> = {
  heuristic: 'heurística',
  lighthouse: 'Lighthouse',
  axe: 'axe-core',
  playwright: 'navegador',
  ai: 'IA',
  skipped: 'não avaliado',
  'npm-audit': 'npm audit',
};

/** Seen as "online" while it claimed something in the last minute (it polls every few seconds). */
export const RUNNER_ONLINE_MS = 60_000;

export type Tone = 'good' | 'fair' | 'poor' | 'none';

export function scoreTone(score: number | null | undefined): Tone {
  if (score === null || score === undefined) return 'none';
  if (score >= 90) return 'good';
  if (score >= 60) return 'fair';
  return 'poor';
}

export const TONE_TEXT: Record<Tone, string> = { good: 'text-ok', fair: 'text-signal', poor: 'text-err', none: 'text-white/50' };

export const shownScore = (score: number | null | undefined) => (score === null || score === undefined ? '–' : String(Math.round(score)));

export const points = (value: number | null | undefined) => (Math.round((value ?? 0) * 10) / 10).toLocaleString('pt-BR');

export function checkStatus(check: Pick<AuditCheck, 'score'>): { key: 'skip' | 'pass' | 'warn' | 'fail'; label: string } {
  if (check.score === null) return { key: 'skip', label: 'Não avaliado' };
  if (check.score >= 1) return { key: 'pass', label: 'OK' };
  if (check.score >= 0.5) return { key: 'warn', label: 'Atenção' };
  return { key: 'fail', label: 'Falhou' };
}

/** Share of the overall score a category holds in this report: its weight over the weights of the scored ones. */
export function categoryShare(report: AuditReport, category: AuditCategory): number {
  if (category.score === null) return 0;
  if (typeof category.share === 'number') return category.share / 100;
  const weights = report.weights ?? {};
  const weightOf = (c: AuditCategory) => (typeof c.weight === 'number' ? c.weight : (weights[c.id] ?? 0));
  const total = report.categories.filter((c) => c.score !== null).reduce((sum, c) => sum + weightOf(c), 0);
  return total ? weightOf(category) / total : 0;
}

/** Points of the overall score each category failed to add, biggest first. */
export function overallLosses(report: AuditReport): { category: AuditCategory; lost: number }[] {
  return report.categories
    .filter((c) => c.score !== null)
    .map((category) => ({ category, lost: Math.round((100 - (category.score ?? 0)) * categoryShare(report, category) * 10) / 10 }))
    .filter((item) => item.lost > 0)
    .sort((a, b) => b.lost - a.lost);
}

export interface ExplainedCheck extends AuditCheck {
  lost: number;
  lostOverall: number;
  weightShare: number;
  toReach100: string;
}

function toReach100(check: AuditCheck): string {
  if (check.score === null) return 'Não entrou na nota: a verificação não pôde ser feita nesta execução.';
  if (check.score >= 1) return 'Nada a fazer: passou.';
  const parts: string[] = [];
  if (check.details) parts.push(check.details.trim().replace(/\.?$/, '.'));
  parts.push(check.recommendation ? check.recommendation.trim().replace(/\.?$/, '.') : `Corrija o que fez "${check.title}" falhar nas páginas e itens listados.`);
  return parts.join(' ');
}

/**
 * What each check cost the category and the overall score. Reports from
 * auditor 0.2 carry these numbers; older ones get them computed the same way.
 */
export function explainChecks(report: AuditReport, category: AuditCategory): ExplainedCheck[] {
  const scored = category.checks.filter((c) => c.score !== null);
  const total = scored.reduce((sum, c) => sum + c.weight, 0);
  const share = categoryShare(report, category);
  const round = (v: number) => Math.round(v * 10) / 10;
  return category.checks
    .map((check): ExplainedCheck => {
      const lost = check.lost ?? (check.score === null || !total ? 0 : round((100 * check.weight * (1 - check.score)) / total));
      return {
        ...check,
        lost,
        lostOverall: check.lostOverall ?? round(lost * share),
        weightShare: check.weightShare ?? (check.score === null || !total ? 0 : round((100 * check.weight) / total)),
        toReach100: check.toReach100 ?? toReach100(check),
      };
    })
    .sort((a, b) => b.lost - a.lost || (a.score ?? 2) - (b.score ?? 2));
}

/** Per-category change against an earlier run; null where either side has no score. */
export function scoreDelta(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  return Math.round(current) - Math.round(previous);
}

export function formatDelta(delta: number | null): string {
  if (delta === null) return '';
  if (delta === 0) return '=';
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;
}

export function isOpen(run: Pick<AuditRun, 'status'> | null | undefined): boolean {
  return run?.status === 'queued' || run?.status === 'running';
}

/** Sites with something open first, then worst score first, so what needs attention leads. */
export function sortSites(sites: AuditSite[]): AuditSite[] {
  return [...sites].sort((a, b) => {
    const open = Number(isOpen(b.lastRun)) - Number(isOpen(a.lastRun));
    if (open) return open;
    const sa = a.lastScored?.score ?? Number.POSITIVE_INFINITY;
    const sb = b.lastScored?.score ?? Number.POSITIVE_INFINITY;
    return sa - sb || a.name.localeCompare(b.name, 'pt-BR');
  });
}

export function upsertRun(runs: AuditRun[], run: AuditRun, limit = 30): AuditRun[] {
  const rest = runs.filter((r) => r.id !== run.id);
  return [run, ...rest].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
}

/** Applies a pushed run to the site cards: it becomes the last run, and the last scored one when done. */
export function applyRunToSites(sites: AuditSite[], run: AuditRun): AuditSite[] {
  return sites.map((site) => {
    if (site.slug !== run.siteSlug) return site;
    const lastRun = !site.lastRun || site.lastRun.id === run.id || run.createdAt >= site.lastRun.createdAt ? run : site.lastRun;
    const lastScored =
      run.status === 'done' && (!site.lastScored || site.lastScored.id === run.id || (run.finishedAt ?? 0) >= (site.lastScored.finishedAt ?? 0))
        ? run
        : site.lastScored;
    return { ...site, lastRun, lastScored };
  });
}

/** Reads a report.json the owner picked: the whole object, or `{ report }` as the API returns it. */
export function parseReportFile(text: string): AuditReport {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('O arquivo não é um JSON válido.');
  }
  const candidate = (value && typeof value === 'object' && 'report' in value ? (value as { report: unknown }).report : value) as Partial<AuditReport> | null;
  if (!candidate || typeof candidate.url !== 'string' || !candidate.overall || !Array.isArray(candidate.categories)) {
    throw new Error('Não parece um report.json do auditor: faltam url, overall ou categories.');
  }
  return candidate as AuditReport;
}

/** The command that starts the PC runner, with a placeholder for the token the owner keeps. */
export function runnerCommand(origin: string, auditorPath = 'G:\\auditor'): string {
  return `node scripts/audit-runner.mjs --hub ${origin} --token <token do agente> --auditor ${auditorPath}`;
}

export function isRunnerOnline(seenAt: number, now = Date.now()): boolean {
  return now - seenAt < RUNNER_ONLINE_MS;
}

export const ADSENSE_PHASE_LABEL: Record<AdsensePhase, string> = {
  1: 'Fase 1',
  2: 'Fase 2',
  3: 'Fase 3 (com o smoke test das ferramentas)',
};

export const ADSENSE_VETO: Record<AdsenseVetoStatus, { key: 'pass' | 'fail' | 'warn' | 'skip'; label: string }> = {
  pass: { key: 'pass', label: 'OK' },
  fail: { key: 'fail', label: 'Veto' },
  review: { key: 'warn', label: 'Revisão humana' },
  not_measured: { key: 'skip', label: 'Não medido' },
};

export const ADSENSE_CRITERION_STATUS: Record<string, string> = {
  measured: 'medido',
  partial: 'parte não medida',
  not_measured: 'não medido',
  na: 'não se aplica',
};

export const ADSENSE_ALERT: Record<AdsenseAlertLevel, 'fail' | 'warn' | 'skip' | 'pass'> = { danger: 'fail', warning: 'warn', info: 'skip', ok: 'pass' };

export const ADSENSE_THRESHOLDS = 'Abaixo de 60, não reenviar · 60 a 74, corrigir primeiro · 75 a 84, reenvio condicional sem bloqueios duros · 85 ou mais, pronto para reenviar. Qualquer veto bloqueia, seja qual for a nota.';

/** Same reading as the auditor: blocked or below 60 is bad, ready and clean is good, anything else needs work. */
export function adsenseTone(verdict: Pick<AdsenseVerdict, 'blocked' | 'band' | 'clean'>): 'pass' | 'warn' | 'fail' {
  if (verdict.blocked || verdict.band === 'nao-reenviar') return 'fail';
  if (verdict.band === 'pronto' && verdict.clean) return 'pass';
  return 'warn';
}

const PUBLISHER_ID = /^(ca-)?pub-\d{10,20}$/;

/** Cleans the AdSense fields of the site form; empty fields are left out so the auditor keeps its defaults. */
export function adsenseOptions(input: { phase: AdsensePhase; publisherId: string; searchConsole: string; review: string }): { options: AuditAdsenseOptions } | { error: string } {
  const publisherId = input.publisherId.trim();
  if (publisherId && !PUBLISHER_ID.test(publisherId)) return { error: 'Publisher ID: use o formato ca-pub-0000000000000000.' };
  const searchConsole = input.searchConsole.trim();
  const review = input.review.trim();
  return {
    options: {
      phase: input.phase,
      ...(publisherId ? { publisherId } : {}),
      ...(searchConsole ? { searchConsole } : {}),
      ...(review ? { review } : {}),
    },
  };
}

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?=[:/?#]|$)/i;

/**
 * Reads the address field of the site form. With `autoHttps` on, an address typed without a scheme
 * gets https:// (http:// for localhost, where dev servers rarely speak TLS); one that already has
 * http:// or https:// is kept as typed.
 */
export function siteAddress(raw: string, autoHttps: boolean): { url: string } | { error: string } {
  let url = raw.trim();
  if (autoHttps && url && !HAS_SCHEME.test(url)) {
    const bare = url.replace(/^\/+/, '');
    url = `${LOCAL_HOST.test(bare) ? 'http' : 'https'}://${bare}`;
  }
  try {
    const parsed = new URL(url);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) return { url };
  } catch {
    // falls through to the error below
  }
  return { error: autoHttps ? 'Endereço inválido. Use algo como tools.codes ou http://localhost:3000.' : 'Endereço: comece com http:// ou https://.' };
}
