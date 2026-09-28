// Simulates agents against a local hub so the dashboard can be exercised
// without the real Willow. Registers two agents on first run (tokens are kept
// in .fake-agents.json, gitignored) and then loops forever emitting runs.
//
//   pnpm dev            # in one terminal
//   pnpm seed:fake      # in another; HUB_URL overrides http://localhost:5178

import { readFile, writeFile } from 'node:fs/promises';

const HUB = process.env.HUB_URL ?? 'http://localhost:5178';
const STORE = new URL('../.fake-agents.json', import.meta.url);

const AGENTS = [
  {
    slug: 'fake-willow',
    name: 'Willow (simulado)',
    kind: 'runtime',
    project: 'questlog',
    description: 'Importa eventos de Pokémon GO das notícias oficiais. Simulado pelo seed.',
  },
  {
    slug: 'fake-asset-auditor',
    name: 'Auditor de assets (simulado)',
    kind: 'claude-code',
    project: 'questlog',
    description: 'Subagente do Claude Code que julga sprites obsoletos. Simulado pelo seed.',
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (base) => base + Math.random() * base;

async function loadTokens() {
  try {
    return JSON.parse(await readFile(STORE, 'utf8'));
  } catch {
    return {};
  }
}

async function register() {
  const tokens = await loadTokens();
  for (const a of AGENTS) {
    // A saved token outlives a wiped local D1 (new database_id, deleted .wrangler);
    // the hub then answers 401 and the agent must be registered again.
    if (tokens[a.slug]) {
      const probe = await fetch(`${HUB}/ingest/control`, { headers: { Authorization: `Bearer ${tokens[a.slug]}` } });
      if (probe.ok) continue;
      delete tokens[a.slug];
    }
    const res = await fetch(`${HUB}/api/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) });
    if (res.status === 409) throw new Error(`${a.slug} ja existe mas o token nao esta em .fake-agents.json — apague o estado local (.wrangler/state) e rode de novo.`);
    if (!res.ok) throw new Error(`Registro de ${a.slug} falhou: ${res.status} ${await res.text()}`);
    tokens[a.slug] = (await res.json()).token;
    console.log(`registrado ${a.slug}`);
  }
  await writeFile(STORE, JSON.stringify(tokens, null, 2));
  return tokens;
}

function client(token) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  return {
    async send(run, events) {
      const res = await fetch(`${HUB}/ingest/events`, { method: 'POST', headers, body: JSON.stringify({ run, events }) });
      if (!res.ok) throw new Error(`ingest ${res.status}: ${await res.text()}`);
      return (await res.json()).control;
    },
    async control() {
      return (await fetch(`${HUB}/ingest/control`, { headers })).json();
    },
  };
}

const EVENTS = ['Community Day de Outubro', 'Hora do Holofote: Pikachu', 'Dia de Reides Lendárias', 'Semana da Aventura', 'Festival das Luzes'];

async function willowLoop(token) {
  const hub = client(token);
  for (;;) {
    const ctl = await hub.control();
    if (ctl.desiredState !== 'online') {
      await sleep(3000);
      continue;
    }
    const externalId = `job-${Date.now()}`;
    const name = EVENTS[Math.floor(Math.random() * EVENTS.length)];
    const run = { externalId, title: `Importar: ${name}` };
    const url = `https://pokemongo.com/news/${name.toLowerCase().replace(/\W+/g, '-')}`;

    const steps = [
      [{ type: 'stage', message: 'Coletando páginas' }],
      [{ type: 'tool_call', message: `GET ${url}`, payload: { url } }],
      [{ type: 'tool_result', message: 'HTTP 200 · 3 imagens baixadas', payload: { status: 200, images: 3, bytes: 48213 } }],
      [{ type: 'stage', message: 'Extraindo com Claude' }],
      'model',
      [{ type: 'stage', message: 'Enriquecendo sprites e variantes' }],
      [{ type: 'log', message: 'Variante "costume_2026" resolvida por nome', payload: { variant: 'costume_2026' } }],
      'finish',
    ];

    console.log(`[willow] ${run.title}`);
    let control = await hub.send({ ...run, status: 'running' }, [{ type: 'state', message: 'Job iniciado' }]);
    for (const step of steps) {
      await sleep(jitter(1500));
      if (control.cancel) {
        await hub.send({ ...run, status: 'cancelled', summary: 'Cancelado pelo hub' }, [{ type: 'state', level: 'warn', message: 'Cancelado pelo hub' }]);
        console.log('[willow] cancelado');
        break;
      }
      if (step === 'model') {
        const usage = { input_tokens: 18000 + Math.round(Math.random() * 8000), output_tokens: 2500 + Math.round(Math.random() * 1500) };
        const failed = Math.random() < 0.15;
        control = await hub.send(
          { ...run, addUsage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, costUsd: (usage.input_tokens * 5 + usage.output_tokens * 25) / 1e6 } },
          [{ type: 'model_call', message: 'claude-opus-5 · extração estruturada', payload: { model: 'claude-opus-5', usage, duration_ms: 41000 } }],
        );
        if (failed) {
          await hub.send({ ...run, status: 'failed', summary: 'Schema invalido apos retry' }, [
            { type: 'error', message: 'Saida do modelo nao passou no schema (retry esgotado)', payload: { issues: [{ path: ['phases', 0, 'start'], message: 'Invalid date' }] } },
          ]);
          console.log('[willow] falhou');
          break;
        }
        continue;
      }
      if (step === 'finish') {
        await hub.send({ ...run, status: 'done', summary: `2 rascunhos criados para ${name}` }, [{ type: 'stage', message: 'Rascunho pronto para revisão' }]);
        console.log('[willow] pronto');
        break;
      }
      control = await hub.send(run, step);
    }
    await sleep(jitter(6000));
  }
}

async function auditorLoop(token) {
  const hub = client(token);
  for (;;) {
    await sleep(jitter(12000));
    const run = { externalId: `agent-${Date.now()}`, title: 'Auditar bucket de sprites obsoletos' };
    console.log('[auditor] inicio');
    await hub.send({ ...run, status: 'running' }, [{ type: 'state', message: 'SubagentStart' }]);
    for (const [tool, input, out] of [
      ['Read', 'scripts/pogo-sweep.report.json', '214 sprites marcados como stale'],
      ['Grep', 'pm0025.*shiny', '3 referências encontradas'],
      ['Read', 'src/data/variations.ts', 'tabela com 1.812 linhas'],
    ]) {
      await sleep(jitter(1200));
      await hub.send(run, [{ type: 'tool_call', message: `${tool} ${input}`, payload: { tool_name: tool, tool_input: input } }]);
      await sleep(jitter(600));
      await hub.send(run, [{ type: 'tool_result', message: out }]);
    }
    await sleep(jitter(1500));
    await hub.send({ ...run, status: 'done', summary: '12 sprites podem ser removidos; 3 ainda referenciados' }, [
      { type: 'message', message: '12 sprites podem ser removidos com segurança.' },
      { type: 'state', message: 'SubagentStop' },
    ]);
    console.log('[auditor] fim');
  }
}

/** The hub is a separate process; wait for it instead of dying on ECONNREFUSED. */
async function waitForHub() {
  for (let warned = false; ; ) {
    try {
      await fetch(`${HUB}/api/agents`);
      return;
    } catch {
      if (!warned) console.log(`Esperando o hub em ${HUB} — rode \`pnpm dev\` em outro terminal.`);
      warned = true;
      await sleep(2000);
    }
  }
}

await waitForHub();
const tokens = await register();
await Promise.all([willowLoop(tokens['fake-willow']), auditorLoop(tokens['fake-asset-auditor'])]);
