// Continuous context for the chat listener: one Claude Code session per issue
// (or per room when the message has no issue), resumed with `claude --resume`,
// and a queue that never runs two rounds on the same session at once.

const ISSUE_REF = /#ISS-([1-9][0-9]{0,15})\b/i;
const THREAD_LIMIT = 2000;
const SESSION_LIMIT = 500;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const roomPart = (message) => `room:${message.roomId ?? 'geral'}`;

/**
 * The conversation a message belongs to. An #ISS-123 in the text wins; a reply
 * inherits the issue of the message it answers; otherwise the room. Issue keys
 * keep the room so a private chat never shares a session with another chat.
 */
export function conversationKey(message, threads = new Map()) {
  const ref = ISSUE_REF.exec(message.text ?? '');
  if (ref) return `${roomPart(message)}|issue:${ref[1]}`;
  if (message.replyTo != null && threads.has(message.replyTo)) return threads.get(message.replyTo);
  return roomPart(message);
}

export const isIssueKey = (key) => key.includes('|issue:');

/** Remembers which issue each seen message belongs to, so replies keep the issue. */
export function noteThread(threads, message) {
  const key = conversationKey(message, threads);
  if (!isIssueKey(key)) return key;
  threads.set(message.id, key);
  while (threads.size > THREAD_LIMIT) threads.delete(threads.keys().next().value);
  return key;
}

/** Session ids per conversation key, persisted with the listener state. */
export function createSessionStore(initial = {}) {
  const map = new Map(Object.entries(initial ?? {}));
  return {
    get: (key) => map.get(key),
    set(key, value) {
      const prev = map.get(key);
      map.delete(key);
      map.set(key, { ...prev, ...value, updatedAt: Date.now() });
      while (map.size > SESSION_LIMIT) map.delete(map.keys().next().value);
    },
    delete: (key) => map.delete(key),
    toJSON: () => Object.fromEntries(map),
  };
}

/** Arguments for one `claude -p` round, fresh or resumed. */
export function claudeArgs({ agent, allow = [], resume, permissionMode }) {
  const out = ['-p', '--output-format', 'json'];
  if (resume) out.push('--resume', resume);
  if (agent) out.push('--agent', agent);
  if (permissionMode) out.push('--permission-mode', permissionMode);
  if (allow.length) out.push('--allowedTools', allow.join(','));
  return out;
}

/** Reads `--output-format json`: one result object, or an array of events ending in one. */
export function parseClaudeJson(stdout) {
  const raw = String(stdout ?? '').trim();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // Some versions print log lines before the JSON; take the last line that parses.
    for (const line of raw.split(/\r?\n/).reverse()) {
      try {
        data = JSON.parse(line);
        break;
      } catch {
        // keep looking
      }
    }
  }
  if (Array.isArray(data)) data = [...data].reverse().find((e) => e?.type === 'result') ?? data.at(-1);
  if (!data || typeof data !== 'object') throw new Error('claude não devolveu JSON');
  return {
    text: typeof data.result === 'string' ? data.result : '',
    // The id goes back on the command line (a shell on Windows), so only plain ids pass.
    sessionId: typeof data.session_id === 'string' && SESSION_ID.test(data.session_id) ? data.session_id : null,
    isError: data.is_error === true || (typeof data.subtype === 'string' && data.subtype.startsWith('error')),
  };
}

/**
 * One round for a conversation. Resumes the saved session; if that fails (the
 * session was deleted, for example), opens a new one with the full prompt and
 * logs it. A timeout is not retried: the round may already have done work.
 *
 * exec(prompt, resumeId) resolves to parseClaudeJson's shape or rejects; an
 * error with `timeout: true` marks a round that ran out of time.
 */
export async function askWithSession({ key, store, exec, resumePrompt, freshPrompt, log = () => {} }) {
  const saved = store.get(key)?.sessionId;
  if (saved) {
    try {
      const result = await exec(resumePrompt, saved);
      if (result.isError) throw new Error(result.text || 'claude respondeu com erro');
      store.set(key, { sessionId: result.sessionId ?? saved });
      return { ...result, resumed: true };
    } catch (err) {
      if (err?.timeout) throw err;
      log(`${key}: não consegui retomar a sessão ${saved} (${err?.message ?? err}); abrindo uma nova`);
      store.delete(key);
    }
  }
  const result = await exec(freshPrompt, null);
  if (result.isError) throw new Error(result.text || 'claude respondeu com erro');
  if (result.sessionId) store.set(key, { sessionId: result.sessionId });
  else log(`${key}: claude não informou session_id; a próxima menção abre outra sessão`);
  return { ...result, resumed: false };
}

/**
 * FIFO per key. Items of the same key run one after the other; different keys
 * may run side by side up to `concurrency`. onBusy(true|false) follows whether
 * anything is running.
 */
export function createKeyedQueue({ run, concurrency = 1, onBusy = () => {} }) {
  const waiting = new Map();
  const running = new Set();
  let idleWaiters = [];
  let busy = false;
  const setBusy = (value) => {
    if (busy === value) return;
    busy = value;
    onBusy(value);
  };

  function settleIdle() {
    if (running.size || waiting.size) return;
    setBusy(false);
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  function pump() {
    for (const [key, items] of waiting) {
      if (running.size >= concurrency) break;
      if (running.has(key)) continue;
      const item = items.shift();
      if (!items.length) waiting.delete(key);
      setBusy(true);
      running.add(key);
      Promise.resolve()
        .then(() => run(key, item))
        .catch(() => {})
        .finally(() => {
          running.delete(key);
          pump();
          settleIdle();
        });
    }
  }

  return {
    push(key, item) {
      const items = waiting.get(key) ?? [];
      items.push(item);
      waiting.set(key, items);
      pump();
    },
    pending: (key) => waiting.get(key)?.length ?? 0,
    isRunning: (key) => running.has(key),
    idle: () => (running.size || waiting.size ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve()),
  };
}
