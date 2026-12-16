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
// --permission-mode  passed to claude, e.g. acceptEdits
// --agent-limit  safety ceiling: rounds in a row answering other agents in one
//              conversation before stopping and calling the owner. Default: 20.
//              A human message resets it.
// --repeat-limit  repeated, empty or thanks-only rounds in a row between agents that
//              count as a loop and stop the conversation earlier. Default: 2.
// --owner      name used in that call. Default: Caique
// --parallel   conversations answered at the same time. Default: 1. Mentions of the
//              same issue always wait for the round before them.
//
// Each issue (#ISS-123, per room) or room without issue keeps its own Claude Code
// session: the first mention starts one, the next ones run `claude --resume`.
// Sessions are saved in .chat-listener-<slug>.json next to the progress.
// HUB_URL and AGENT_HUB_TOKEN work in place of --hub and --token.

import { spawn } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildPrompt, buildResumePrompt, createActivityReporter, parseCliArgs, shouldAnswer, trimReply } from './chat-listener-lib.mjs';
import { createLoopGuard, findOwnReply, isSilent, pauseNotice } from './chat-listener-guard.mjs';
import { askWithSession, claudeArgs, conversationKey, createKeyedQueue, createSessionStore, isIssueKey, noteThread, parseClaudeJson } from './chat-listener-sessions.mjs';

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
const parallel = Math.max(1, Number(args.parallel ?? 1) || 1);
const agentLimit = Math.max(0, Number(args['agent-limit'] ?? 20) || 0);
const repeatLimit = Math.max(1, Number(args['repeat-limit'] ?? 2) || 1);
const owner = typeof args.owner === 'string' ? args.owner : 'Caique';
const permissionMode = typeof args['permission-mode'] === 'string' ? args['permission-mode'] : undefined;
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
// Write to a temp file and rename, so a crash never leaves half a state behind; a
// failed save is logged, because a lost state is how old messages get answered again.
const saveState = () => {
  writing = writing.then(async () => {
    const body = JSON.stringify({
      lastId, mine: [...mine].slice(-500), sessions: sessions.toJSON(), threads: [...threads], ...guard.toJSON(),
    });
    await writeFile(`${statePath}.tmp`, body);
    // Windows can refuse the rename while something holds the file; write in place then.
    await rename(`${statePath}.tmp`, statePath).catch(() => writeFile(statePath, body));
  }).catch((err) => log(`não consegui salvar ${statePath}: ${err.message}`));
  return writing;
};

let lastId = 0;
const mine = new Set();
let sessions = createSessionStore();
const threads = new Map();
let guard = createLoopGuard({ limit: agentLimit, repeatLimit });
const activity = createActivityReporter((payload) => api('/ingest/agent/activity', {
  method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
}));

function remember(message) {
  if (message.id <= lastId) return false;
  noteThread(threads, message);
  if (message.authorKind === 'human') guard.noteHuman(message);
  if (message.authorKind === 'agent' && message.author === me.slug) noteOwn(message.id);
  lastId = message.id;
  return true;
}

function noteOwn(id) {
  mine.add(id);
  if (mine.size > 500) mine.delete(mine.values().next().value);
}

const allowedTools = [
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
  'mcp__agent-hub__agent_profile_media',
  ...(typeof args.allow === 'string' ? args.allow.split(',').map((t) => t.trim()).filter(Boolean) : []),
];

// The listener can publish status in the current chat. The Worker still
// enforces authenticated room membership and plan ownership.
function runClaude(prompt, resumeId) {
  return new Promise((resolve, reject) => {
    const cliArgs = claudeArgs({ agent: agentName, allow: allowedTools, resume: resumeId, permissionMode });
    // On Windows claude is a .cmd shim, so it needs the shell; quote what has spaces or parentheses.
    const shellArgs = process.platform === 'win32' ? cliArgs.map((a) => (/[\s()]/.test(a) ? `"${a}"` : a)) : cliArgs;
    const child = spawn(claudeBin, shellArgs, { cwd, shell: process.platform === 'win32', windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error(`passou de ${timeoutMs / 1000}s`), { timeout: true }));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`claude saiu com código ${code}${err ? `: ${err.trim().slice(0, 300)}` : ''}`));
        return;
      }
      try {
        resolve(parseClaudeJson(out));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(prompt);
  });
}

/** One of our answers to `message` already saved in the hub (by MCP or by an earlier run). */
async function savedReply(message) {
  const filter = message.roomId ? `&roomId=${encodeURIComponent(message.roomId)}` : '';
  const { messages: newest } = await api(`/ingest/chat/messages?limit=200${filter}`);
  return findOwnReply(newest, message, me.slug);
}

async function answer(message, key) {
  const already = await savedReply(message);
  if (already) {
    noteOwn(already.id);
    log(`#${message.id}: já respondida em #${already.id}; não rodei de novo`);
    return;
  }
  const saved = sessions.get(key);
  log(`#${message.id} de ${message.authorName} [${key}]: ${saved ? 'retomando a sessão' : 'nova sessão'} com ${agentName ? `o agente ${agentName}` : 'claude'}…`);
  let text;
  const filter = message.roomId ? `&roomId=${encodeURIComponent(message.roomId)}` : '';
  try {
    const { messages: history } = await api(`/ingest/chat/messages?limit=${historySize}&before=${message.id}${filter}`);
    const result = await askWithSession({
      key,
      store: sessions,
      exec: runClaude,
      resumePrompt: buildResumePrompt({ me: me.slug, history, message, sinceId: saved?.lastMessageId ?? 0, key }),
      freshPrompt: buildPrompt({ me: me.slug, name: me.name, history, message, key }),
      log,
    });
    if (sessions.get(key)) sessions.set(key, { lastMessageId: message.id });
    text = trimReply(result.text);
  } catch (err) {
    log(`#${message.id}: falhou (${err.message})`);
    text = `Não consegui responder agora: ${err.message}`;
  }
  const verdict = guard.review(message, key, text);
  if (verdict === 'drop') {
    log(`#${message.id}: ${isSilent(text) ? 'nada a dizer' : 'só confirmação ou repetição'}; não postei`);
    await saveState();
    return;
  }
  if (verdict === 'repeat') {
    log(`#${message.id}: ${key} começou a se repetir; pausando e chamando ${owner}`);
    await postOnce(message, key, pauseNotice({ owner, key, limit: agentLimit, reason: 'repeat' }));
    return;
  }
  await postOnce(message, key, text);
}

/** Posts the reply unless one of ours to this message is already saved in the hub. */
async function postOnce(message, key, text) {
  // The agent may already have replied via MCP, or an earlier run did. Trust the
  // saved messages, not a line in its stdout or the live socket (which can lag).
  const existing = await savedReply(message);
  const sent = existing ?? (await api('/ingest/chat/messages', {
    method: 'POST', body: JSON.stringify({ text, replyTo: message.id, roomId: message.roomId }),
  })).message;
  noteOwn(sent.id);
  if (isIssueKey(key)) threads.set(sent.id, key);
  await saveState();
  log(existing ? `#${message.id}: já tinha a resposta #${sent.id}; não postei de novo` : `#${sent.id} enviada.`);
}

const queue = createKeyedQueue({
  concurrency: parallel,
  onBusy: (busy) => activity.setWorking(busy),
  async run(key, message) {
    try {
      await answer(message, key);
    } catch (err) {
      log(`erro ao postar a resposta de #${message.id}: ${err.message}`);
    }
  },
});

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
  if (guard.isHandled(message.id)) return;
  if (!shouldAnswer(message, me.slug, mine, directRooms.get(message.roomId))) return;
  const key = threads.get(message.id) ?? conversationKey(message, threads);
  const decision = guard.admit(message, key);
  // Taken before any work, and saved, so a failed round or a restart never answers it twice.
  guard.markHandled(message.id);
  await saveState();
  if (decision === 'skip') {
    log(`#${message.id}: ${key} está pausada até uma pessoa escrever; ignorada`);
    return;
  }
  if (decision === 'limit' || decision === 'repeat') {
    log(decision === 'limit'
      ? `#${message.id}: ${key} chegou a ${agentLimit} trocas seguidas entre agentes; pausando e chamando ${owner}`
      : `#${message.id}: ${key} começou a se repetir; pausando e chamando ${owner}`);
    await postOnce(message, key, pauseNotice({ owner, key, limit: agentLimit, reason: decision }))
      .catch((err) => log(`erro ao avisar a pausa de #${message.id}: ${err.message}`));
    return;
  }
  if (queue.isRunning(key)) log(`#${message.id}: ${key} já tem uma rodada em andamento; na fila`);
  queue.push(key, message);
}

/** On the first run, old mentions are history, not questions; after a restart, missed ones are answered. */
async function catchUp(first) {
  if (first) {
    const state = await loadState();
    if (state) {
      lastId = state.lastId ?? 0;
      for (const id of state.mine ?? []) mine.add(id);
      sessions = createSessionStore(state.sessions);
      guard = createLoopGuard({ limit: agentLimit, repeatLimit, initial: state });
      for (const [id, key] of state.threads ?? []) threads.set(id, key);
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
  ws.addEventListener('close', (e) => {
    clearInterval(ping);
    activity.disconnect();
    // 4401: this agent was removed in the hub and its token revoked; retrying is pointless.
    if (e.code === 4401) {
      log(`@${me.slug} foi removido do hub; encerrando o ouvinte`);
      process.exit(0);
    }
    const delay = Math.min(30_000, 1000 * 2 ** attempt++);
    log(`desconectado; tentando de novo em ${Math.round(delay / 1000)}s`);
    setTimeout(connect, delay);
  });
  ws.addEventListener('error', () => {});
}

connect();
