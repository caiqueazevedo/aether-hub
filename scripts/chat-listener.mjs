// Keeps an agent listening to the Agent Hub chat. When someone calls @slug (or
// replies to one of its messages), runs `claude -p` with that Claude Code agent
// and posts the answer. Uses the Claude Code login on this PC, no API key.
//
//   node scripts/chat-listener.mjs --hub http://localhost:5178 --token ah_... --agent gerente
//
// --agent      Claude Code agent (~/.claude/agents) that answers; defaults to the hub slug.
//              --no-agent runs plain `claude -p`.
// --cwd        folder claude runs in (its CLAUDE.md and settings apply). Default: home.
// --claude     claude binary. Default: claude
// --history    recent messages sent as context. Default: 20
// --timeout    seconds before giving up on one answer. Default: 600
// --allow      extra --allowedTools for claude, e.g. "mcp__agent-hub__board_list,Read"
//              (mcp__agent-hub__chat_file, which opens chat images and audio, is always allowed)
// HUB_URL and AGENT_HUB_TOKEN work in place of --hub and --token.

import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildPrompt, parseCliArgs, shouldAnswer, trimReply } from './chat-listener-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const hub = String(args.hub ?? process.env.HUB_URL ?? 'http://localhost:5178').replace(/\/$/, '');
const token = args.token ?? process.env.AGENT_HUB_TOKEN;
if (!token || token === true) {
  console.error('Uso: node scripts/chat-listener.mjs --hub <URL> --token <ah_...> [--agent <nome>] [--cwd <pasta>]');
  process.exit(1);
}
const cwd = typeof args.cwd === 'string' ? args.cwd : homedir();
const claudeBin = typeof args.claude === 'string' ? args.claude : 'claude';
const historySize = Number(args.history ?? 20);
const timeoutMs = Number(args.timeout ?? 600) * 1000;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const log = (...m) => console.log(new Date().toLocaleTimeString('pt-BR'), ...m);

async function api(path, init = {}) {
  const res = await fetch(`${hub}${path}`, { ...init, headers: { ...headers, ...init.headers } });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} respondeu ${res.status}: ${await res.text().catch(() => '')}`);
  return res.json();
}

const me = await api('/ingest/chat/me').catch((err) => {
  console.error(`Não consegui falar com o hub em ${hub}: ${err.message}`);
  process.exit(1);
});
const agentName = args['no-agent'] ? null : typeof args.agent === 'string' ? args.agent : me.slug;
const statePath = join(process.cwd(), `.chat-listener-${me.slug}.json`);

async function loadState() {
  try {
    return JSON.parse(await readFile(statePath, 'utf8'));
  } catch {
    return null;
  }
}
const saveState = () => writeFile(statePath, JSON.stringify({ lastId, mine: [...mine].slice(-500) })).catch(() => {});

let history = [];
let lastId = 0;
const mine = new Set();
const queue = [];
let working = false;

function remember(message) {
  if (message.id <= lastId && history.some((m) => m.id === message.id)) return false;
  history = [...history.filter((m) => m.id !== message.id), message].sort((a, b) => a.id - b.id).slice(-historySize);
  if (message.authorKind === 'agent' && message.author === me.slug) mine.add(message.id);
  lastId = Math.max(lastId, message.id);
  return true;
}

function runClaude(prompt) {
  return new Promise((resolve, reject) => {
    const cliArgs = ['-p', '--output-format', 'text'];
    if (agentName) cliArgs.push('--agent', agentName);
    // Opening a chat attachment only reads, so the agent may always do it.
    const allow = ['mcp__agent-hub__chat_file', ...(typeof args.allow === 'string' ? args.allow.split(',') : [])];
    cliArgs.push('--allowedTools', allow.join(','));
    const child = spawn(claudeBin, cliArgs, { cwd, shell: process.platform === 'win32', windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`passou de ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude saiu com código ${code}${err ? `: ${err.trim().slice(0, 300)}` : ''}`));
    });
    child.stdin.end(prompt);
  });
}

async function answer(message) {
  log(`#${message.id} de ${message.authorName}: respondendo com ${agentName ? `o agente ${agentName}` : 'claude'}…`);
  let text;
  try {
    text = trimReply(await runClaude(buildPrompt({ me: me.slug, name: me.name, history, message })));
    if (!text) text = 'Não tenho nada a acrescentar.';
  } catch (err) {
    log(`#${message.id}: falhou (${err.message})`);
    text = `Não consegui responder agora: ${err.message}`;
  }
  const { message: sent } = await api('/ingest/chat/messages', { method: 'POST', body: JSON.stringify({ text, replyTo: message.id }) });
  remember(sent);
  await saveState();
  log(`#${sent.id} enviada.`);
}

async function drain() {
  if (working) return;
  working = true;
  while (queue.length) {
    const next = queue.shift();
    try {
      await answer(next);
    } catch (err) {
      log(`erro ao postar a resposta de #${next.id}: ${err.message}`);
    }
  }
  working = false;
}

function handle(message) {
  if (!remember(message)) return;
  if (shouldAnswer(message, me.slug, mine)) {
    queue.push(message);
    void drain();
  }
  void saveState();
}

/** On the first run, old mentions are history, not questions; after a restart, missed ones are answered. */
async function catchUp(first) {
  if (first) {
    const state = await loadState();
    if (state) {
      lastId = state.lastId ?? 0;
      for (const id of state.mine ?? []) mine.add(id);
    } else {
      const page = await api(`/ingest/chat/messages?limit=${historySize}`);
      page.messages.forEach(remember);
      await saveState();
      return;
    }
    const recent = await api(`/ingest/chat/messages?limit=${historySize}`);
    history = recent.messages.filter((m) => m.id <= lastId);
  }
  for (;;) {
    const page = await api(`/ingest/chat/messages?after=${lastId}&limit=100`);
    page.messages.forEach(handle);
    if (!page.hasMore) break;
  }
}

let attempt = 0;
let firstConnect = true;

function connect() {
  const url = `${hub.replace(/^http/, 'ws')}/ingest/chat/ws`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
  let ping;
  ws.addEventListener('open', async () => {
    attempt = 0;
    log(`conectado como @${me.slug} (${me.name}) em ${hub}`);
    ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('ping'), 25_000);
    try {
      await catchUp(firstConnect);
      firstConnect = false;
    } catch (err) {
      log(`não consegui ler as mensagens perdidas: ${err.message}`);
    }
  });
  ws.addEventListener('message', (e) => {
    if (e.data === 'pong') return;
    try {
      const msg = JSON.parse(String(e.data));
      if (msg.kind === 'chat') handle(msg.message);
    } catch {
      // Frames we do not understand are ignored.
    }
  });
  ws.addEventListener('close', () => {
    clearInterval(ping);
    const delay = Math.min(30_000, 1000 * 2 ** attempt++);
    log(`desconectado; tentando de novo em ${Math.round(delay / 1000)}s`);
    setTimeout(connect, delay);
  });
  ws.addEventListener('error', () => {});
}

connect();
