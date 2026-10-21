// Feeds the cockpit from the owner's PC: the Worker cannot read the disk, so
// this pushes the backlog (G:\ai-workspace\backlog\apps) every 60 s and the
// night panel's snapshot (G:\affection\tools\monitor, :8095) every 15 s.
// Run by the plantão as the `cockpit-sync` service; `--once` sends each once.
//
// The agent `cockpit-sync` is registered on the first run (segment `operacao`)
// and its token kept in .cockpit-sync.json (gitignored), like seed-fake-agent.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { appPaths, newestDate, toOpsReport, toPortfolioApp } from './lib/cockpit-sync-lib.mjs';

const HUB = process.env.HUB_URL ?? 'http://localhost:5178';
const BACKLOG = process.env.BACKLOG_DIR ?? 'G:\\ai-workspace\\backlog\\apps';
const MONITOR = process.env.MONITOR_URL ?? 'http://127.0.0.1:8095';
const STORE = new URL('../.cockpit-sync.json', import.meta.url);
const ONCE = process.argv.includes('--once');
const PORTFOLIO_EVERY_MS = 60_000;
const OPS_EVERY_MS = 15_000;

const AGENT = {
  slug: 'cockpit-sync',
  name: 'Cockpit sync',
  kind: 'runtime',
  project: 'agent-hub',
  description: 'Manda o backlog e o painel da madrugada do PC para o cockpit.',
  segment: 'operacao',
  controllable: false,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);

async function ensureSegment() {
  const res = await fetch(`${HUB}/api/segments`);
  const { segments = [] } = res.ok ? await res.json() : {};
  if (segments.some((s) => s.slug === AGENT.segment)) return;
  const created = await fetch(`${HUB}/api/segments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: AGENT.segment, name: 'Operação', description: 'O que mantém a operação de pé.' }),
  });
  if (!created.ok && created.status !== 409) throw new Error(`Segmento ${AGENT.segment}: ${created.status} ${await created.text()}`);
}

async function register() {
  const saved = JSON.parse(await readFile(STORE, 'utf8').catch(() => '{}'));
  // A saved token outlives a wiped local D1; the hub then answers 401 and we register again.
  if (saved.token) {
    const probe = await fetch(`${HUB}/ingest/control`, { headers: { Authorization: `Bearer ${saved.token}` } });
    if (probe.ok) return saved.token;
  }
  await ensureSegment();
  const res = await fetch(`${HUB}/api/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(AGENT) });
  if (res.status === 409) throw new Error(`${AGENT.slug} ja existe mas o token nao esta em .cockpit-sync.json — apague o agente no hub e rode de novo.`);
  if (!res.ok) throw new Error(`Registro de ${AGENT.slug} falhou: ${res.status} ${await res.text()}`);
  const { token } = await res.json();
  await writeFile(STORE, JSON.stringify({ token }, null, 2));
  console.log(`registrado ${AGENT.slug}`);
  return token;
}

async function lastCommit(dir) {
  if (!existsSync(dir)) return null;
  try {
    const { stdout } = await run('git', ['-C', dir, 'log', '-1', '--format=%cs', '--', '.'], { timeout: 10_000 });
    return stdout.trim() || null;
  } catch {
    return null; // Not a git repo, or git missing: the card just shows no age.
  }
}

async function readPortfolio() {
  const apps = [];
  for (const name of (await readdir(BACKLOG)).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const file = JSON.parse(await readFile(join(BACKLOG, name), 'utf8'));
      const dates = await Promise.all(appPaths(file.app?.path).map(lastCommit));
      apps.push(toPortfolioApp(file, newestDate(dates)));
    } catch (err) {
      console.warn(`[portfolio] ${name} ignorado: ${err.message}`);
    }
  }
  return { apps };
}

async function readOps() {
  const res = await fetch(`${MONITOR}/api/status`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`painel ${res.status}`);
  return toOpsReport(await res.json());
}

async function put(token, path, body) {
  const res = await fetch(`${HUB}/ingest/cockpit${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PUT ${path} ${res.status}: ${await res.text()}`);
}

/** Reporting is best-effort: a dead panel or a restarting hub only costs one round. */
async function tick(label, fn) {
  try {
    await fn();
    if (ONCE) console.log(`[${label}] ok`);
  } catch (err) {
    console.warn(`[${label}] ${err.message}`);
  }
}

async function loop(every, label, fn) {
  for (;;) {
    await tick(label, fn);
    if (ONCE) return;
    await sleep(every);
  }
}

async function waitForHub() {
  for (let warned = false; ; ) {
    try {
      await fetch(`${HUB}/api/agents`);
      return;
    } catch {
      if (!warned) console.log(`Esperando o hub em ${HUB}.`);
      warned = true;
      await sleep(2000);
    }
  }
}

await waitForHub();
const token = await register();
await Promise.all([
  loop(PORTFOLIO_EVERY_MS, 'portfolio', async () => put(token, '/portfolio', await readPortfolio())),
  loop(OPS_EVERY_MS, 'madrugada', async () => put(token, '/ops/madrugada', await readOps())),
]);
