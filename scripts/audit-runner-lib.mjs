// Pure helpers of the audit runner, kept apart so the tests can import them.

export { parseCliArgs } from './chat-listener-lib.mjs';

/** The hub refuses reports above 1.9 MB; stay a little under it. */
export const MAX_REPORT_BYTES = 1_850_000;

/**
 * Arguments for `node <auditor>/src/cli.js`. The start command runs only when
 * the owner started the runner with --allow-start: the hub can't make this PC
 * run a command on its own.
 */
export function buildAuditorArgs(job, settings) {
  const options = job.options ?? {};
  const args = [job.url, '--out', settings.outDir];
  const notes = [];
  if (job.startCommand) {
    if (settings.allowStart) {
      args.push('--start', job.startCommand);
      if (job.cwd) args.push('--cwd', job.cwd);
    } else {
      notes.push('O site tem comando de start, mas o executor não foi iniciado com --allow-start: ele não sobe o site.');
    }
  }
  if (Number.isInteger(options.maxPages) && options.maxPages > 0) args.push('--max-pages', String(options.maxPages));
  if (Array.isArray(options.categories) && options.categories.length) args.push('--only', options.categories.join(','));
  if (options.responsive) args.push('--responsive', options.responsive);
  if (options.lighthouse === false) args.push('--no-lighthouse');
  if (options.ai === false) args.push('--no-ai');
  if (options.externalLinks === false) args.push('--no-external-links');
  if (options.adsense && typeof options.adsense === 'object') {
    const adsense = options.adsense;
    args.push('--adsense');
    if ([1, 2, 3].includes(adsense.phase)) args.push('--adsense-phase', String(adsense.phase));
    if (adsense.publisherId) args.push('--publisher-id', adsense.publisherId);
    if (adsense.searchConsole) args.push('--search-console', adsense.searchConsole);
    if (adsense.review) args.push('--adsense-review', adsense.review);
  }
  if (settings.chromePath) args.push('--chrome-path', settings.chromePath);
  if (settings.config) args.push('--config', settings.config);
  return { args, notes };
}

/** Splits streamed output into whole lines, keeping a partial last line for the next chunk. */
export function lineSplitter() {
  let rest = '';
  return {
    push(chunk) {
      const text = rest + chunk;
      const parts = text.split(/\r?\n|\r/);
      rest = parts.pop() ?? '';
      return parts.filter((line) => line.trim());
    },
    flush() {
      const last = rest.trim() ? [rest] : [];
      rest = '';
      return last;
    },
  };
}

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

/**
 * Makes a report fit the hub. Scores, checks and improvements stay whole; what
 * goes first is the bulk behind them: long item and page lists, then the
 * responsive scenarios, then every item list. The full report stays on the PC.
 */
export function compactReport(report, maxBytes = MAX_REPORT_BYTES) {
  const copy = structuredClone(report);
  delete copy.outputDir;
  if (bytesOf(copy) <= maxBytes) return { report: copy, trimmed: false, bytes: bytesOf(copy) };

  const notes = [];
  const adsense = copy.adsense && typeof copy.adsense === 'object' ? copy.adsense : null;
  const checks = () => [...(copy.categories ?? []), ...(adsense?.criteria ?? [])].flatMap((group) => group.checks ?? []);
  const cut = (list, max) => (Array.isArray(list) && list.length > max ? list.slice(0, max) : list);
  const reviewItems = () => (adsense?.review ? [...(adsense.review.pending ?? []), ...(adsense.review.confirmed ?? []), ...(adsense.review.cleared ?? [])] : []);

  for (const check of checks()) {
    check.items = cut(check.items, 10);
    check.pages = cut(check.pages, 10);
  }
  for (const item of copy.improvements ?? []) item.pages = cut(item.pages, 10);
  if (adsense) {
    for (const veto of adsense.vetoes ?? []) veto.evidence = cut(veto.evidence, 10);
    for (const alert of adsense.alerts ?? []) alert.pages = cut(alert.pages, 10);
    for (const item of reviewItems()) item.hints = cut(item.hints, 10);
    if (adsense.inventory) {
      adsense.inventory.errors = cut(adsense.inventory.errors, 10);
      adsense.inventory.sitemaps = cut(adsense.inventory.sitemaps, 10);
    }
  }
  notes.push('Relatório reduzido para caber no hub: listas de itens e páginas cortadas em 10. O completo está no PC.');

  if (bytesOf(copy) > maxBytes) {
    for (const category of copy.categories ?? []) {
      if (category.data && category.data.kind === 'responsive') {
        category.data = { ...category.data, scenarios: category.data.scenarios.filter((s) => s.pages?.some((p) => p.error || Object.values(p.checks ?? {}).includes('fail'))).slice(0, 40) };
      } else if (category.data) {
        category.data = null;
      }
    }
  }
  if (bytesOf(copy) > maxBytes) {
    for (const check of checks()) delete check.items;
    if (adsense?.inventory) {
      delete adsense.inventory.errors;
      delete adsense.inventory.sitemaps;
    }
  }
  if (bytesOf(copy) > maxBytes) {
    for (const check of checks()) check.pages = cut(check.pages, 3);
    for (const item of copy.improvements ?? []) item.pages = cut(item.pages, 3);
    copy.improvements = cut(copy.improvements, 60);
    if (adsense) {
      for (const item of reviewItems()) delete item.hints;
      for (const veto of adsense.vetoes ?? []) veto.evidence = cut(veto.evidence, 3);
      for (const alert of adsense.alerts ?? []) alert.pages = cut(alert.pages, 3);
    }
  }
  copy.notes = [...(copy.notes ?? []), ...notes];
  return { report: copy, trimmed: true, bytes: bytesOf(copy) };
}

/** Last lines of output for the failure message, when the auditor ends without a report. */
export function failureMessage(code, lines) {
  const tail = lines.filter((line) => line.trim()).slice(-3).join(' | ');
  const base = code === null ? 'O auditor foi interrompido' : `O auditor terminou com código ${code} e sem relatório`;
  return (tail ? `${base}: ${tail}` : base).slice(0, 1000);
}
