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
//              (chat_file, chat_post and the room-scoped chat_plan tools are allowed by default)
// HUB_URL and AGENT_HUB_TOKEN work in place of --hub and --token.

import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildPrompt, createActivityReporter, findAttachmentReply, parseCliArgs, shouldAnswer, trimReply } from './chat-listener-lib.mjs';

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
let writing = Promise.resolve();
const saveState = () => {
  writing = writing.then(() => writeFile(statePath, JSON.stringify({ lastId, mine: [...mine].slice(-500) }))).catch(() => {});
  return writing;
};

let lastId = 0;
const mine = new Set();
const queue = [];
const activity = createActivityReporter((payload) => api('/ingest/agent/activity', {
  method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
}));
let working = false;

function remember(message) {
  if (message.id <= lastId) return false;
  if (message.authorKind === 'agent' && message.author === me.slug) noteOwn(message.id);
  lastId = message.id;
  return true;
}

function noteOwn(id) {
  mine.add(id);
  if (mine.size > 500) mine.delete(mine.values().next().value);
}

function runClaude(prompt) {
  return new Promise((resolve, reject) => {
    const cliArgs = ['-p', '--output-format', 'text'];
    if (agentName) cliArgs.push('--agent', agentName);
    // The listener can publish status in the current chat. The Worker still
    // enforces authenticated room membership and plan ownership.
    const allow = [
      'mcp__agent-hub__chat_file',
      'mcp__agent-hub__chat_post',
      'mcp__agent-hub__chat_plan_list',
      'mcp__agent-hub__chat_plan_create',
      'mcp__agent-hub__chat_plan_update_task',
      'mcp__agent-hub__chat_issue_projects',
      'mcp__agent-hub__chat_issue_create',
      'mcp__agent-hub__chat_issue_read',
      'mcp__agent-hub__chat_decision_ask',
      'mcp__agent-hub__chat_decision_list',
      ...(typeof args.allow === 'string' ? args.allow.split(',') : []),
    ];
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
  const filter = message.roomId ? `&roomId=${encodeURIComponent(message.roomId)}` : '';
  try {
    const { messages: history } = await api(`/ingest/chat/messages?limit=${historySize}&before=${message.id}${filter}`);
    text = trimReply(await runClaude(buildPrompt({ me: me.slug, name: me.name, history, message })));
    if (!text) text = 'Não tenho nada a acrescentar.';
  } catch (err) {
    log(`#${message.id}: falhou (${err.message})`);
    text = `Não consegui responder agora: ${err.message}`;
  }
  // The agent may already have replied via MCP with the attachment. Trust the saved
  // message, not a line in its stdout or the live socket (which can lag).
  const { messages: newest } = await api(`/ingest/chat/messages?limit=200${filter}`);
  const attached = findAttachmentReply(newest, message, me.slug);
  const sent = attached ?? (await api('/ingest/chat/messages', {
    method: 'POST', body: JSON.stringify({ text, replyTo: message.id, roomId: message.roomId }),
  })).message;
  noteOwn(sent.id);
  await saveState();
  log(`#${sent.id} enviada.`);
}

async function drain() {
  if (working) return;
  working = true;
  activity.setWorking(true);
  try {
    while (queue.length) {
      const next = queue.shift();
      try {
        await answer(next);
      } catch (err) {
        log(`erro ao postar a resposta de #${next.id}: ${err.message}`);
      }
    }
  } finally {
    working = false;
    activity.setWorking(false);
  }
}

async function handle(message, directRooms) {
  if (message.id <= lastId) return;
  const isUndirectedHuman = message.roomId && message.authorKind === 'human' &&
    message.replyTo === null && !message.mentions.length;
  if (isUndirectedHuman && !directRooms.has(message.roomId)) {
    const { rooms } = await api('/ingest/chat/rooms');
    for (const room of rooms) directRooms.set(room.id, room.agents.length === 1);
    if (!directRooms.has(message.roomId)) directRooms.set(message.roomId, false);
  }
  if (!remember(message)) return;
  if (shouldAnswer(message, me.slug, mine, directRooms.get(message.roomId))) {
    queue.push(message);
    void drain();
  }
}

/** On the first run, old mentions are history, not questions; after a restart, missed ones are answered. */
async function catchUp(first) {
  if (first) {
    const state = await loadState();
    if (state) {
      lastId = state.lastId ?? 0;
      for (const id of state.mine ?? []) mine.add(id);
    } else {
      const page = await api(`/ingest/chat/messages?scope=all&limit=${historySize}`);
      page.messages.forEach(remember);
      await saveState();
      return;
    }
  }
  const directRooms = new Map();
  for (;;) {
    const page = await api(`/ingest/chat/messages?scope=all&after=${lastId}&limit=100`);
    for (const message of page.messages) await handle(message, directRooms);
    await saveState();
    if (!page.hasMore) break;
  }
}

let attempt = 0;
let firstConnect = true;
let polling = false;
let pending = false;
async function sync() {
  pending = true;
  if (polling) return;
  polling = true;
  try {
    while (pending) {
      pending = false;
      await catchUp(firstConnect);
      firstConnect = false;
    }
  } catch (err) {
    log(`não consegui ler as mensagens perdidas: ${err.message}`);
  } finally {
    polling = false;
  }
}

function connect() {
  const url = `${hub.replace(/^http/, 'ws')}/ingest/chat/ws?scope=all`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
  let ping;
  ws.addEventListener('open', async () => {
    attempt = 0;
    activity.connect();
    log(`conectado como @${me.slug} (${me.name}) em ${hub}`);
    ping = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send('ping');
      activity.heartbeat();
      void sync();
    }, 25_000);
    await sync();
  });
  ws.addEventListener('message', (e) => {
    if (e.data === 'pong') return;
    try {
      const msg = JSON.parse(String(e.data));
      if (msg.kind === 'chat') void sync();
    } catch {
      // Frames we do not understand are ignored.
    }
  });
  ws.addEventListener('close', () => {
    clearInterval(ping);
    activity.disconnect();
    const delay = Math.min(30_000, 1000 * 2 ** attempt++);
    log(`desconectado; tentando de novo em ${Math.round(delay / 1000)}s`);
    setTimeout(connect, delay);
  });
  ws.addEventListener('error', () => {});
}

connect();
