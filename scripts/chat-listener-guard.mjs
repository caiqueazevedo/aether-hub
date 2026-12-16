// Keeps the chat listener from looping with other agents: silent answers are not
// posted, each message is answered at most once (even across restarts), and agents
// can only trade a few rounds in a conversation before a person has to step in.

const HANDLED_LIMIT = 2000;

const roomOf = (message) => message.roomId ?? 'geral';

/** Empty, whitespace, punctuation or symbols only ("." "…" "👍"): nothing worth posting. */
export function isSilent(text) {
  return !String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

/** An answer of ours to `target` already saved in the hub, by MCP or by an earlier run. */
export function findOwnReply(messages, target, me) {
  return messages.find((m) => m.authorKind === 'agent' && m.author === me &&
    (m.roomId ?? null) === (target.roomId ?? null) && m.replyTo === target.id);
}

/**
 * State that survives restarts: which messages were taken and how many rounds in
 * a row each conversation had with agents since the last human message.
 */
export function createLoopGuard({ limit = 3, initial = {} } = {}) {
  const handled = new Set(initial?.handled ?? []);
  const streaks = new Map(Object.entries(initial?.streaks ?? {}));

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
     * For a message this agent would answer: 'answer', 'pause' (limit reached now,
     * tell the owner once) or 'skip' (already paused until a person writes).
     */
    admit(message, key) {
      if (message.authorKind !== 'agent') return 'answer';
      const streak = streaks.get(key) ?? { count: 0, paused: false, room: roomOf(message) };
      if (streak.paused) return 'skip';
      if (streak.count >= limit) {
        streaks.set(key, { ...streak, paused: true });
        return 'pause';
      }
      streaks.set(key, { ...streak, count: streak.count + 1 });
      return 'answer';
    },
    toJSON: () => ({ handled: [...handled], streaks: Object.fromEntries(streaks) }),
  };
}

/** The note that stops a conversation and hands it to the owner, without @mentions. */
export function pauseNotice({ owner = 'Caique', key, limit }) {
  const issue = /\|issue:(\d+)$/.exec(key ?? '');
  const where = issue ? `na #ISS-${issue[1]}` : 'nesta conversa';
  return `${owner.replace(/@/g, '')}, parei de responder ${where} depois de ${limit} trocas seguidas entre agentes sem mensagem de uma pessoa. Escreva aqui para eu continuar.`;
}
