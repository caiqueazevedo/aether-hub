import { useEffect, useId, useRef, useState } from 'react';
import type { ChatAgentPlan, ChatDecision, ChatDecisionPanel } from '../../shared/types';
import { chatLink } from '../lib/chat';
import { IssueText } from './IssueReferences';
import './chat-decision-tabs.css';

type Agent = { slug: string; name: string };
type Props = {
  plans: ChatAgentPlan[] | undefined;
  data: ChatDecisionPanel | undefined;
  roster: Agent[];
  onAnswer(id: string, selection: number[]): Promise<void>;
  error?: string | null;
  onRetry?: () => void;
  nested?: boolean;
  roomId?: string;
};

const tabs = ['Maya', 'Claudin', 'Caique'];
const statuses = { waiting: 'Aguardando', in_progress: 'Em progresso', done: 'Concluído' };

const pref = 'agent-hub.chat.decision-agents';
function readAliases(): Record<number, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(pref) ?? '{}');
    return { 0: typeof parsed?.[0] === 'string' ? parsed[0] : '', 1: typeof parsed?.[1] === 'string' ? parsed[1] : '' };
  } catch { return {}; }
}

function Question({ item, roomId, onAnswer }: { item: ChatDecision; roomId?: string; onAnswer: Props['onAnswer'] }) {
  const id = useId();
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState('');
  // Issue previews resolve in the active room, not necessarily the question’s source.
  const otherRoom = item.roomId !== roomId;
  function content(text: string, htmlFor?: string) {
    if (!otherRoom) return <IssueText text={text} htmlFor={htmlFor} />;
    return htmlFor ? <label htmlFor={htmlFor}>{text}</label> : text;
  }
  const answered = item.selection !== null || sent;
  async function submit() {
    if (!selected.length || busy || answered) return;
    setBusy(true);
    setFailure('');
    try {
      await onAnswer(item.id, selected);
      setSent(true);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Não foi possível responder. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }
  return <form className="nw-card p-2 text-sm" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <p className="nw-note mb-1">@{item.askedBy.slug}
      {otherRoom && <> · <a className="nw-link" href={chatLink(item.roomId, item.answerMessageId ?? undefined)}>
        {item.roomId ? 'Abrir conversa de origem' : 'Chat geral'}
      </a></>}
      {item.issue && <> · {content('#ISS-' + item.issue.id + ' ' + item.issue.title)}</>}
    </p>
    <fieldset disabled={busy || answered} className="min-w-0">
      <legend className="font-semibold">{content(item.question)}</legend>
      {!answered && <p className="nw-note">{item.multiple ? 'Escolha uma ou mais opções' : 'Escolha uma opção'}</p>}
      {item.options.map((option, i) => <div key={i} className="chat-decision-option">
        <input id={id + '-' + i} name={id} type={item.multiple ? 'checkbox' : 'radio'} aria-label={option}
          checked={(item.selection ?? selected).includes(i)}
          onChange={event => setSelected(!item.multiple ? [i] : event.target.checked
            ? [...selected, i].sort((a, b) => a - b) : selected.filter(value => value !== i))} />
        <span>{content(option, id + '-' + i)}</span>
      </div>)}
    </fieldset>
    {failure && !answered && <p role="alert" className="text-err">{failure}</p>}
    {answered ? <p role="status" className="text-ok">Respondida</p> :
      <button className="nw-control nw-primary mt-1 w-full" disabled={busy || !selected.length}>
        {busy ? 'Enviando…' : 'Responder'}
      </button>}
  </form>;
}

function Work({ plans, all, slug }: { plans: ChatAgentPlan[]; all: ChatDecisionPanel['blockers']; slug: string }) {
  const blockers = all.filter(item => item.agentSlug === slug);
  const ids = new Set(all.map(item => item.issueId));
  function blocked(title: string) {
    return Array.from(title.matchAll(/(?<![\p{L}\p{N}_#])#ISS-([1-9]\d{0,15})(?![\p{L}\p{N}_])/giu))
      .some(match => ids.has(Number(match[1])));
  }
  return <>
    {!plans.length && !blockers.length && <p className="nw-note">Nenhuma tarefa nesta conversa.</p>}
    {blockers.map(item => <article className="nw-card p-2 text-sm" key={item.issueId}>
      <p className="chat-decision-blocked">Bloqueado · {item.pending} {item.pending === 1 ? 'pergunta' : 'perguntas'}</p>
      <IssueText text={'#ISS-' + item.issueId + ' ' + item.title} />
    </article>)}
    {plans.map(plan => {
      const done = plan.tasks.filter(task => task.status === 'done').length;
      const progress = done + ' de ' + plan.tasks.length + ' concluídas';
      return <article key={plan.id} className="nw-card p-2 text-sm">
        <strong><IssueText text={plan.title} /></strong>
        <p className="nw-note">@{plan.agent.slug} · {progress}</p>
        <progress className="my-2 block h-2 w-full accent-acc-strong" value={done} max={plan.tasks.length}
          aria-label={'Progresso de ' + plan.title} aria-valuetext={progress} />
        <ul className="space-y-2">
          {plan.tasks.map(task => {
            const held = task.status !== 'done' && (blocked(task.title) || blocked(plan.title));
            return <li key={task.id}>
              <IssueText text={task.title} />
              <p className={'text-xs ' + (held ? 'chat-decision-blocked' : task.status === 'done' ? 'text-ok' :
                task.status === 'waiting' ? 'nw-note' : 'text-acc-strong')}>{held ? 'Bloqueado' : statuses[task.status]}</p>
            </li>;
          })}
        </ul>
      </article>;
    })}
  </>;
}

export function ChatDecisionTabs({ roomId, plans, data, roster, onAnswer, error, onRetry }: Props) {
  const prefix = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [active, setActive] = useState(0);
  const [aliases, setAliases] = useState(readAliases);
  useEffect(() => {
    const refresh = () => setAliases(readAliases());
    window.addEventListener(pref, refresh);
    return () => window.removeEventListener(pref, refresh);
  }, []);
  function assign(index: number, slug: string) {
    const updated = { ...aliases, [index]: slug };
    setAliases(updated);
    try {
      localStorage.setItem(pref, JSON.stringify(updated));
      window.dispatchEvent(new Event(pref));
    } catch { /* Storage unavailable: keep this selection in memory. */ }
  }
  const exact = (key: string) => roster.find(agent => agent.slug.toLowerCase() === key)
    ?? roster.find(agent => agent.name.trim().toLowerCase() === key);
  const maya = exact('maya');
  const claudin = exact('claudin') ?? roster.find(agent => agent.slug === 'claude' && agent !== maya);
  const fixed = [maya, claudin];
  const pending = data?.questions.filter(item => item.selection === null).length ?? 0;
  return <section className="chat-decisions" aria-label="Planos de tarefas dos agentes">
    <div role="tablist" aria-label="Tarefas e decisões">
      {tabs.map((name, i) => <button key={name} type="button" role="tab" aria-selected={active === i}
        id={prefix + 'tab' + i} aria-controls={prefix + 'panel' + i} tabIndex={active === i ? 0 : -1}
        ref={element => { buttons.current[i] = element; }}
        onClick={() => setActive(i)} onKeyDown={event => {
          const next = new Map([['ArrowLeft', (i + 2) % 3], ['ArrowRight', (i + 1) % 3], ['Home', 0], ['End', 2]]).get(event.key);
          if (next === undefined) return;
          event.preventDefault();
          setActive(next);
          buttons.current[next]?.focus();
        }}>{name}{i === 2 && pending > 0 && <span aria-label={pending + ' pendentes'}> {pending}</span>}</button>)}
    </div>
    {error && <p role="alert" className="nw-note">{error}{' '}
      {onRetry && <button type="button" className="nw-link" onClick={onRetry}>Tentar novamente</button>}
    </p>}
    {tabs.map((name, i) => {
      const candidates = roster.filter(agent => !fixed.includes(agent) && (fixed[1-i] || agent.slug !== aliases[1-i]));
      const agent = fixed[i] ?? candidates.find(entry => entry.slug === aliases[i]);
      const loading = !data || (i !== 2 && !plans);
      return <div role="tabpanel" id={prefix + 'panel' + i} aria-labelledby={prefix + 'tab' + i}
        tabIndex={0} hidden={active !== i} key={name} className="mt-3 space-y-2">
        {loading && !error && <p className="nw-note">Carregando…</p>}
        {i === 2 ? <>
          {data?.questions.length === 0 && <p className="nw-note">Nenhuma pergunta para você.</p>}
          {data?.questions.map(item => <Question roomId={roomId} key={item.id} item={item} onAnswer={onAnswer} />)}
        </> : active === i && <>
          {!fixed[i] && <select className="nw-control w-full" aria-label={'Agente de ' + name}
            value={agent?.slug ?? ''} onChange={event => assign(i, event.target.value)}>
            <option value="">Selecionar agente</option>
            {candidates.map(entry => <option key={entry.slug} value={entry.slug}>{entry.name} (@{entry.slug})</option>)}
          </select>}
          {agent && plans && <Work plans={plans.filter(plan => plan.agent.slug === agent.slug)}
            slug={agent.slug} all={data?.blockers ?? []} />}
        </>}
      </div>;
    })}
  </section>;
}
