import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { runAudit } from '../run.js';
import { writeHtmlReport } from '../report/html.js';
import { writeJsonReport } from '../report/json.js';
import { AUDITS } from '../audits/index.js';

const MAX_LOG = 2000;

export function overridesFromForm(form, reportsDir) {
  const overrides = { output: { dir: reportsDir, formats: ['json', 'html'] } };
  const url = form.get('url')?.trim();
  if (url) {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Use um endereço http ou https.');
    overrides.url = parsed.href;
  }
  const start = form.get('start')?.trim();
  const cwd = form.get('cwd')?.trim();
  if (start) overrides.start = { command: start, cwd: cwd ? path.resolve(cwd) : process.cwd() };
  const maxPages = Number.parseInt(form.get('maxPages') ?? '', 10);
  if (Number.isFinite(maxPages) && maxPages > 0) overrides.crawl = { maxPages: Math.min(maxPages, 500) };
  const known = new Set(AUDITS.map((audit) => audit.id));
  const categories = form.getAll('categories').filter((id) => known.has(id));
  if (categories.length && categories.length < known.size) overrides.categories = categories;
  const responsive = form.get('responsive');
  if (responsive === 'off') overrides.responsive = { enabled: false };
  else if (responsive === 'quick' || responsive === 'full') overrides.responsive = { preset: responsive };
  if (form.get('browser') !== 'on') overrides.browser = { enabled: false };
  if (form.get('lighthouse') !== 'on') overrides.lighthouse = { enabled: false };
  if (form.get('ai') !== 'on') overrides.ai = { enabled: false };
  const chromePath = form.get('chromePath')?.trim();
  if (chromePath) overrides.browser = { ...overrides.browser, executablePath: path.resolve(chromePath) };
  if (form.get('adsense') === 'on') {
    const adsense = { enabled: true };
    const phase = Number.parseInt(form.get('adsensePhase') ?? '', 10);
    if ([1, 2, 3].includes(phase)) adsense.phase = phase;
    const searchConsole = form.get('searchConsole')?.trim();
    if (searchConsole) adsense.searchConsole = path.resolve(searchConsole);
    const review = form.get('adsenseReview')?.trim();
    if (review) adsense.review = path.resolve(review);
    overrides.adsense = adsense;
  }
  return overrides;
}

export function createJobs(reportsDir, { runner = runAudit } = {}) {
  const jobs = new Map();

  async function execute(job, configPath, overrides) {
    const log = (message) => {
      job.log.push(message);
      if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
    };
    try {
      const config = await loadConfig(configPath, overrides);
      job.url = config.url;
      const report = await runner(config, { log });
      if (config.output.formats.includes('json')) await writeJsonReport(report);
      if (config.output.formats.includes('html')) await writeHtmlReport(report);
      job.reportId = path.basename(report.outputDir);
      job.status = 'done';
    } catch (error) {
      job.status = 'error';
      job.error = error.message;
      log(`Erro: ${error.message}`);
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  }

  return {
    start(form) {
      const overrides = overridesFromForm(form, reportsDir);
      const configPath = form.get('config')?.trim() || null;
      const job = { id: randomUUID(), status: 'running', url: overrides.url ?? null, startedAt: new Date().toISOString(), log: [], reportId: null, error: null };
      jobs.set(job.id, job);
      job.done = execute(job, configPath ? path.resolve(configPath) : null, overrides);
      return job;
    },
    get(id) {
      return jobs.get(id) ?? null;
    },
    list() {
      return [...jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    }
  };
}
