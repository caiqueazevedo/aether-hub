// Keeps the chat listener from looping with other agents: silent answers are not
// posted, each message is answered at most once (even across restarts), and a
// conversation between agents only stops when it really loops (repeated, empty or
// thanks-only rounds) or reaches a high safety ceiling.

const HANDLED_LIMIT = 2000;
const RECENT = 5;
const SIMILAR = 0.9;

const roomOf = (message) => message.roomId ?? 'geral';

/** Empty, whitespace, punctuation or symbols only ("." "…" "👍"): nothing worth posting. */
export function isSilent(text) {
  return !String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

// Thanks, confirmations and "nothing to add": fine for a person to read, noise
// between agents, and the fuel of a loop.
const ACK_ONLY = /^(?:👍[\s\p{P}\p{S}]*$|(?:ok(?:ay)?|certo|beleza|blz|valeu|obrigad[oa]s?|de nada|combinado|registrad[oa]|encerrad[oa]|perfeito|tudo certo|recebid[oa]|entendid[oa]|anotad[oa]|show|fechado|ignorando|nada a acrescentar|sem mais)\b)[\s\p{P}\p{S}]*(?:(?:👍|ok|valeu|obrigad[oa]s?|combinado|perfeito|fechado|tudo certo|até mais)\b[\s\p{P}\p{S}]*)*$/iu;

/** A reply that only thanks or confirms (no question, no new content). */
export function isAckOnly(text) {
  const plain = String(text ?? '').replace(/@[\w-]+/g, '').trim();
  return !plain.includes('?') && ACK_ONLY.test(plain);
}

/** Lowercase, no accents, mentions or punctuation: what two messages say, not how. */
export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/@[\w-]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 1000);
}

function bigrams(text) {
  const grams = new Map();
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

const numbers = (text) => (text.match(/\p{N}+/gu) ?? []).join(' ');

/**
 * Same or nearly the same words (Dice over character pairs, on normalized text).
 * Different numbers mean new data (another page, another count), never a repeat.
 */
export function isNearDuplicate(a, b) {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (x === y) return true;
  if (x.length < 2 || y.length < 2 || numbers(x) !== numbers(y)) return false;
  const gx = bigrams(x);
  const gy = bigrams(y);
  let shared = 0;
  for (const [gram, n] of gx) shared += Math.min(n, gy.get(gram) ?? 0);
  return (2 * shared) / (x.length - 1 + y.length - 1) >= SIMILAR;
}

/** An answer of ours to `target` already saved in the hub, by MCP or by an earlier run. */
export function findOwnReply(messages, target, me) {
  return messages.find((m) => m.authorKind === 'agent' && m.author === me &&
    (m.roomId ?? null) === (target.roomId ?? null) && m.replyTo === target.id);
}

const remember = (list, text) => [...(list ?? []), normalizeText(text)].slice(-RECENT);
const repeats = (list, text) => (list ?? []).some((seen) => isNearDuplicate(seen, text));

/**
 * State that survives restarts: which messages were taken and, per conversation
 * with agents since the last human message, how many rounds ran and how many in a
 * row were repeats. `limit` is the safety ceiling; `repeatLimit` repeated rounds
 * in a row mean a loop.
 */
export function createLoopGuard({ limit = 20, repeatLimit = 2, initial = {} } = {}) {
  const handled = new Set(initial?.handled ?? []);
  const streaks = new Map(Object.entries(initial?.streaks ?? {}));
  const fresh = (message) => ({ count: 0, repeats: 0, paused: false, reason: null, room: roomOf(message), seen: [], said: [] });

  function pause(key, streak, reason) {
    streaks.set(key, { ...streak, paused: true, reason });
    return reason;
  }

  return {
    isHandled: (id) => handled.has(id),
    markHandled(id) {
      handled.add(id);
      while (handled.size > HANDLED_LIMIT) handled.delete(handled.values().next().value);
    },
    /** A person wrote in the room: every conversation there starts counting again. */
    noteHuman(message) {
      const room = roomOf(message);
      for (const [key, streak] of streaks) if (streak.room === room) streaks.delete(key);
    },
    /**
     * Before running the agent on a message it would answer: 'answer', 'skip'
     * (paused until a person writes) or the reason to pause now and tell the owner
     * once: 'limit' (safety ceiling) or 'repeat' (the other agent keeps sending the
     * same thing).
     */
    admit(message, key) {
      if (message.authorKind !== 'agent') return 'answer';
      const streak = { ...fresh(message), ...streaks.get(key) };
      if (streak.paused) return 'skip';
      if (streak.count >= limit) return pause(key, streak, 'limit');
      const again = repeats(streak.seen, message.text) || isSilent(message.text) || isAckOnly(message.text);
      const next = {
        ...streak,
        count: streak.count + 1,
        repeats: again ? streak.repeats + 1 : streak.repeats,
        seen: remember(streak.seen, message.text),
      };
      if (next.repeats >= repeatLimit) return pause(key, next, 'repeat');
      streaks.set(key, next);
      return 'answer';
    },
    /**
     * After the agent answered another agent: 'post', 'drop' (silent, thanks-only
     * or a repeat of what we just said: nothing new to post) or 'repeat' (that was
     * one repeat too many: pause and tell the owner). Answers to people always post.
     */
    review(message, key, text) {
      if (isSilent(text)) return 'drop';
      const streak = { ...fresh(message), ...streaks.get(key) };
      if (message.authorKind !== 'agent') {
        // Remembered so the agent can't send the same answer again to the next agent.
        streaks.set(key, { ...streak, said: remember(streak.said, text) });
        return 'post';
      }
      if (isAckOnly(text)) return 'drop';
      if (repeats(streak.said, text)) {
        const next = { ...streak, repeats: streak.repeats + 1 };
        if (next.repeats >= repeatLimit) return pause(key, next, 'repeat');
        streaks.set(key, next);
        return 'drop';
      }
      streaks.set(key, { ...streak, repeats: 0, said: remember(streak.said, text) });
      return 'post';
    },
    toJSON: () => ({ handled: [...handled], streaks: Object.fromEntries(streaks) }),
  };
}

/** The note that stops a conversation and hands it to the owner, without @mentions. */
export function pauseNotice({ owner = 'Caique', key, limit, reason = 'limit' }) {
  const issue = /\|issue:(\d+)$/.exec(key ?? '');
  const where = issue ? `na #ISS-${issue[1]}` : 'nesta conversa';
  const why = reason === 'repeat'
    ? 'porque a conversa entre agentes começou a se repetir'
    : `depois de ${limit} trocas seguidas entre agentes sem mensagem de uma pessoa`;
  return `${owner.replace(/@/g, '')}, parei de responder ${where} ${why}. Escreva aqui para eu continuar.`;
}
