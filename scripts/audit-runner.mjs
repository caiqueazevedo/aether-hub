// Runs on the PC the audits queued on the hub's Auditoria page: takes one from
// the queue, runs the auditor CLI, streams its output and sends report.json back.
// The full reports (HTML, screenshots) stay in the auditor's reports/ folder.
//
//   node scripts/audit-runner.mjs --hub https://hub.exemplo.com --token ah_... --auditor G:\auditor
//
// --auditor      folder of the auditor repo (with src/cli.js). Required.
// --reports      where reports are kept. Default: <auditor>/reports (what `npm run ui` lists)
// --chrome-path  Chrome/Chromium for the auditor, as its --chrome-path
// --config       auditor config file (relative to the auditor folder), as its --config
// --allow-start  lets the auditor run a site's start command when the site is down.
//                Without it, start commands saved on the hub are ignored.
// --interval     seconds between looks at the queue. Default: 5
// --timeout      minutes before giving up on one audit. Default: 60
// --once         takes at most one audit and exits
// HUB_URL and AGENT_HUB_TOKEN work in place of --hub and --token.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildAuditorArgs, compactReport, failureMessage, lineSplitter, parseCliArgs } from './audit-runner-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const hub = String(args.hub ?? process.env.HUB_URL ?? 'http://localhost:5178').replace(/\/$/, '');
const token = args.token ?? process.env.AGENT_HUB_TOKEN;
const auditor = typeof args.auditor === 'string' ? resolve(args.auditor) : null;
if (!token || token === true || !auditor) {
  console.error('Uso: node scripts/audit-runner.mjs --hub <URL> --token <ah_...> --auditor <pasta do auditor> [--chrome-path <chrome>] [--allow-start]');
  process.exit(1);
}
const cli = join(auditor, 'src', 'cli.js');
if (!existsSync(cli)) {
  console.error(`Não achei ${cli}. Aponte --auditor para a pasta do repositório do auditor.`);
  process.exit(1);
}
const reportsDir = typeof args.reports === 'string' ? resolve(args.reports) : join(auditor, 'reports');
const intervalMs = Math.max(2, Number(args.interval ?? 5)) * 1000;
const timeoutMs = Math.max(1, Number(args.timeout ?? 60)) * 60_000;
const settings = {
  allowStart: args['allow-start'] === true,
  chromePath: typeof args['chrome-path'] === 'string' ? args['chrome-path'] : null,
  config: typeof args.config === 'string' ? args.config : null,
};
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const LOG_EVERY_MS = 2500;
const HEARTBEAT_MS = 15_000;

const log = (...m) => console.log(new Date().toLocaleTimeString('pt-BR'), ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, body) {
  const res = await fetch(`${hub}${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  if (!res.ok) throw new Error(`POST ${path} respondeu ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return res.json();
}

/** On Windows, kill() leaves the site the auditor started running; taskkill takes the whole tree. */
function stop(child) {
  if (child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

/** The auditor writes <out>/<stamp>/report.json; returns the newest one. */
async function findReport(outDir) {
  const entries = await readdir(outDir, { withFileTypes: true }).catch(() => []);
  let best = null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = join(outDir, entry.name, 'report.json');
    const info = await stat(file).catch(() => null);
    if (info && (!best || info.mtimeMs > best.mtimeMs)) best = { file, dir: join(outDir, entry.name), name: entry.name, mtimeMs: info.mtimeMs };
  }
  return best;
}

async function execute(job) {
  log(`Auditando ${job.site} (${job.url})`);
  // A folder per run, inside reports/ so the move below stays on one drive.
  const outDir = join(reportsDir, `.hub-${job.id}`);
  await mkdir(outDir, { recursive: true });
  const { args: cliArgs, notes } = buildAuditorArgs(job, { ...settings, outDir });

  const pending = [...notes];
  const allLines = [...notes];
  let cancelled = false;
  let timedOut = false;
  let lastSent = Date.now();

  const child = spawn(process.execPath, [cli, ...cliArgs], { cwd: auditor, env: { ...process.env, FORCE_COLOR: '0' }, windowsHide: true });
  const out = lineSplitter();
  const err = lineSplitter();
  const take = (lines) => {
    for (const line of lines) {
      pending.push(line);
      allLines.push(line);
      if (allLines.length > 400) allLines.shift();
    }
  };
  child.stdout.setEncoding('utf8').on('data', (chunk) => take(out.push(chunk)));
  child.stderr.setEncoding('utf8').on('data', (chunk) => take(err.push(chunk)));
  const exited = new Promise((done) => {
    child.on('error', (error) => { take([`Erro ao iniciar o auditor: ${error.message}`]); done(null); });
    child.on('close', (code) => done(code));
  });

  async function sendLog(force = false) {
    if (!pending.length && !force) return;
    const lines = pending.splice(0, pending.length).slice(-200);
    lastSent = Date.now();
    try {
      const { cancel } = await api(`/ingest/audits/${job.id}/log`, { lines });
      if (cancel && !cancelled) {
        cancelled = true;
        log('Cancelada no hub, parando o auditor.');
        stop(child);
      }
    } catch (error) {
      log(`Não consegui enviar a saída: ${error.message}`);
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    take([`Passou de ${timeoutMs / 60_000} min, parando o auditor.`]);
    stop(child);
  }, timeoutMs);
  const ticker = setInterval(() => void sendLog(Date.now() - lastSent >= HEARTBEAT_MS), LOG_EVERY_MS);

  const code = await exited;
  clearTimeout(timer);
  clearInterval(ticker);
  take([...out.flush(), ...err.flush()]);
  await sendLog();

  try {
    if (cancelled) return await api(`/ingest/audits/${job.id}/result`, { error: 'Cancelada no hub', cancelled: true });
    const found = await findReport(outDir);
    if (!found || timedOut) {
      const message = timedOut ? `Passou de ${timeoutMs / 60_000} min sem terminar` : failureMessage(code, allLines);
      log(message);
      return await api(`/ingest/audits/${job.id}/result`, { error: message });
    }
    const raw = JSON.parse(await readFile(found.file, 'utf8'));
    const { report, trimmed, bytes } = compactReport(raw);
    if (trimmed) log(`Relatório reduzido para ${Math.round(bytes / 1024)} KB para caber no hub.`);
    await api(`/ingest/audits/${job.id}/result`, { report });
    const kept = join(reportsDir, found.name);
    await rename(found.dir, existsSync(kept) ? `${kept}-${job.id.slice(0, 8)}` : kept).catch(() => {});
    log(`Pronto: nota ${report.overall?.score ?? '–'} (${report.overall?.grade ?? '–'}). Completo em ${reportsDir}.`);
  } catch (error) {
    log(`Não consegui fechar a auditoria: ${error.message}`);
    await api(`/ingest/audits/${job.id}/result`, { error: `O executor falhou: ${error.message}`.slice(0, 1000) }).catch(() => {});
  } finally {
    await rm(outDir, { recursive: true, force: true }).catch(() => {});
  }
}

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  log('Saindo depois da auditoria atual (Ctrl+C de novo para sair já).');
});

log(`Executor de auditorias ligado em ${hub}. Auditor: ${auditor}. Relatórios: ${reportsDir}.`);
if (!settings.allowStart) log('Comandos de start dos sites ficam desligados (use --allow-start para permitir).');
let warned = false;
while (!stopping) {
  try {
    const { run } = await api('/ingest/audits/claim');
    warned = false;
    if (run) await execute(run);
    if (args.once === true) break;
    if (!run) await sleep(intervalMs);
  } catch (error) {
    if (!warned) log(`Hub indisponível: ${error.message}. Tentando de novo.`);
    warned = true;
    await sleep(intervalMs * 2);
  }
}
