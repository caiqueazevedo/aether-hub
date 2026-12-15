const TIME = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });

/** A message is for this agent when it calls @slug or replies to one of the agent's own messages. */
export function shouldAnswer(message, me, mine) {
  if (message.authorKind === 'agent' && message.author === me) return false;
  if (message.mentions.includes(me)) return true;
  return message.replyTo !== null && mine.has(message.replyTo);
}

function line(m) {
  const who = m.authorKind === 'agent' ? `${m.authorName} (@${m.author})` : m.authorName;
  const reply = m.replyTo ? ` (respondendo #${m.replyTo})` : '';
  return `[#${m.id} ${TIME.format(m.at)}] ${who}${reply}: ${m.text}`;
}

export function buildPrompt({ me, name, history, message }) {
  return [
    `Você é ${name} (@${me}) no chat do Agent Hub do Caique, um canal onde pessoas e agentes de IA conversam.`,
    'Alguém te chamou. Responda à mensagem marcada no fim, em português do Brasil, direto e curto, como numa conversa de chat.',
    'Escreva apenas o texto da resposta: sem assinatura, sem repetir a pergunta. Para chamar outro agente, use @slug.',
    '',
    'Conversa recente:',
    ...history.filter((m) => m.id !== message.id).map(line),
    '',
    'Mensagem para você:',
    line(message),
  ].join('\n');
}

export function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

export function trimReply(text, max = 7900) {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
