import { IssueDraftReferences, IssueText } from './IssueReferences';
import { ChartNoAxesColumn, ListChecks, Plus, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatCardDraft, ChatCardState } from '../../shared/types';
import { Sheet } from './WorkspaceParts';
import './chat-cards.css';

type Task = Extract<ChatCardDraft, { kind: 'checklist' }>['items'][number];
const emptyTask = (): Task => ({ text: '', subtasks: [] });
const countItems = (items: Task[]) => items.reduce((sum, task) => sum + 1 + task.subtasks.length, 0);

function useCardAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Não foi possível salvar. Tente novamente.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

export function ChatCardEditor({ kind, onSubmit, onClose }: {
  kind: ChatCardDraft['kind']; onSubmit(card: ChatCardDraft): Promise<void>; onClose(): void;
}) {
  const poll = kind === 'poll';
  const [title, setTitle] = useState('');
  const [multiple, setMultiple] = useState(false);
  const [rows, setRows] = useState(() => poll ? [emptyTask(), emptyTask()] : [emptyTask()]);
  const { busy, error, setError, run } = useCardAction();
  const form = useRef<HTMLFormElement>(null);
  const nextFocus = useRef<string | null>(null);
  const total = countItems(rows);
  const limit = poll ? 10 : 20;

  useLayoutEffect(() => {
    if (nextFocus.current !== null) {
      form.current?.querySelector<HTMLInputElement>(`[data-entry="${nextFocus.current}"]`)?.focus();
      nextFocus.current = null;
    }
  }, [rows]);

  function change(index: number, task: Task, focus?: string) {
    nextFocus.current = focus ?? null;
    setRows(rows.map((row, i) => i === index ? task : row));
  }

  function save(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    const name = title.trim();
    if (!name) return setError(poll ? 'Digite a pergunta.' : 'Digite o título da lista.');
    const items = rows.map((row) => ({ text: row.text.trim(), subtasks: row.subtasks.map((s) => s.trim()) }));
    if (items.some((row) => !row.text || row.subtasks.includes(''))) {
      return setError(poll ? 'Preencha todas as opções.' : 'Preencha todas as tarefas e subtarefas.');
    }
    const options = items.map((row) => row.text);
    if (poll && new Set(options.map((s) => s.normalize('NFKC').toLocaleLowerCase('pt-BR'))).size !== options.length) {
      return setError('Use respostas diferentes para cada opção.');
    }
    void run(async () => {
      await onSubmit(poll ? { kind, title: name, multiple, options } : { kind, title: name, items });
      onClose();
    });
  }

  return <Sheet title={poll ? 'Nova enquete' : 'Nova lista de tarefas'} locked={busy} onClose={onClose}>
    <form className="nw-room-form nw-card-editor" ref={form} onSubmit={save} onChange={() => setError('')}>
      <fieldset disabled={busy}>
        <label>{poll ? 'Pergunta' : 'Título da lista'}
          <input className="nw-room-title" autoFocus maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <IssueDraftReferences text={title} />
        {poll && <label>Tipo de resposta
          <select className="nw-room-title" value={multiple ? 'multiple' : 'single'} onChange={(e) => setMultiple(e.target.value === 'multiple')}>
            <option value="single">Escolha única</option>
            <option value="multiple">Múltipla escolha</option>
          </select>
        </label>}
        <div className="nw-card-line"><strong>{poll ? 'Opções' : 'Tarefas'}</strong>
          <small className="nw-note">{poll ? `${rows.length}/10` : `${total}/100 itens`}</small>
        </div>
        {rows.map((row, i) => {
          const label = (poll ? 'Opção ' : 'Tarefa ') + (i + 1);
          return <div key={i}>
            <div className="nw-card-entry">
              <input className="nw-room-title" data-entry={i} aria-label={label} placeholder={label}
                value={row.text} maxLength={poll ? 120 : 160} onChange={(e) => change(i, { ...row, text: e.target.value })} />
              {rows.length > (poll ? 2 : 1) && <button type="button" className="nw-control" aria-label={`Remover ${label.toLowerCase()}`}
                onClick={() => {
                  nextFocus.current = String(Math.min(i, rows.length - 2));
                  setRows(rows.filter((_, n) => i !== n));
                  setError('');
                }}><X size={16} aria-hidden /></button>}
            </div>
            <IssueDraftReferences text={row.text} />
            {!poll && <div className="nw-card-sub">
              {row.subtasks.map((subtask, j) => {
                const subLabel = `Subtarefa ${j + 1} da tarefa ${i + 1}`;
                return <div key={j}>
                  <div className="nw-card-entry">
                    <input className="nw-room-title" data-entry={`${i}.${j}`} aria-label={subLabel} placeholder="Subtarefa" maxLength={160}
                      value={subtask} onChange={(e) => change(i, { ...row, subtasks: row.subtasks.map((s, k) => k === j ? e.target.value : s) })} />
                    <button type="button" className="nw-control" aria-label={`Remover ${subLabel.toLowerCase()}`} onClick={() => {
                      change(i, { ...row, subtasks: row.subtasks.filter((_, k) => k !== j) }, String(i));
                      setError('');
                    }}><X size={16} aria-hidden /></button>
                  </div>
                  <IssueDraftReferences text={subtask} />
                </div>;
              })}
              <button type="button" className="nw-link" disabled={row.subtasks.length >= 20 || total >= 100}
                aria-label={`Adicionar subtarefa à tarefa ${i + 1}`}
                onClick={() => change(i, { ...row, subtasks: [...row.subtasks, ''] }, `${i}.${row.subtasks.length}`)}>
                <Plus size={15} aria-hidden /> Subtarefa
              </button>
            </div>}
          </div>;
        })}
        <button type="button" className="nw-control" disabled={rows.length >= limit || total >= 100}
          onClick={() => { nextFocus.current = String(rows.length); setRows([...rows, emptyTask()]); }}>
          <Plus size={16} aria-hidden /> {poll ? 'Opção' : 'Tarefa'}
        </button>
      </fieldset>
      {error && <p role="alert" className="text-err">{error}</p>}
      <div className="nw-chat-actions">
        <button type="button" className="nw-control" disabled={busy} onClick={onClose}>Cancelar</button>
        <button className="nw-control nw-primary" disabled={busy}>{busy ? 'Publicando…' : 'Publicar no chat'}</button>
      </div>
    </form>
  </Sheet>;
}

export function ChatCardView({ card, state, unavailable, onVote, onCheck }: {
  card: ChatCardDraft; state?: ChatCardState; unavailable?: boolean;
  onVote(selection: number[]): Promise<void>; onCheck(key: string, checked: boolean): Promise<void>;
}) {
  const id = useId();
  const { busy, error, setError, run } = useCardAction();
  // Do not reset an unfinished ballot when another participant votes.
  const [ballot, setBallot] = useState<number[] | null>(null);
  const poll = card.kind === 'poll';
  const Icon = poll ? ChartNoAxesColumn : ListChecks;
  const selected = ballot ?? (state?.kind === 'poll' ? state.selection : []);
  const checked = new Set(state?.kind === 'checklist' ? state.checked : []);
  function check(text: string, key: string) {
    const control = id + '-' + key;
    return <div className="nw-issue-option">
      <input type="checkbox" id={control} aria-label={text} checked={checked.has(key)} disabled={busy}
        onChange={(e) => { const value = e.target.checked; void run(() => onCheck(key, value)); }} />
      <span><IssueText text={text} htmlFor={control} /></span>
    </div>;
  }
  return <section className="nw-card nw-chat-card" aria-labelledby={id} aria-busy={busy}>
    <div className="nw-card-kind"><Icon aria-hidden size={16} /> {poll ? 'Enquete' : 'Checklist'}</div>
    <h3 id={id}><IssueText text={card.title} /></h3>
    {!state && !unavailable && <p className="nw-note" role="status">Carregando…</p>}
    {poll && state?.kind === 'poll' && <form onSubmit={(e) => {
      e.preventDefault();
      if (!selected.length) return setError('Selecione pelo menos uma opção.');
      void run(async () => { await onVote(selected); setBallot(null); });
    }}>
      <fieldset disabled={busy}>
        <legend className="nw-note">{card.multiple ? 'Múltipla escolha' : 'Escolha única'}</legend>
        {card.options.map((option, i) => {
          const count = state.counts[i] ?? 0;
          const control = id + '-' + i;
          return <div className="nw-poll-option nw-issue-option" key={i}>
            <input type={card.multiple ? 'checkbox' : 'radio'} id={control} aria-label={option} name={id} checked={selected.includes(i)}
              onChange={(e) => {
                setError('');
                setBallot(!card.multiple ? [i] : e.target.checked ? [...selected, i] : selected.filter((n) => n !== i));
              }} />
            <span><IssueText text={option} htmlFor={control} /></span>
            <small className="nw-note">{count} {count === 1 ? 'voto' : 'votos'}</small>
          </div>;
        })}
      </fieldset>
      <div className="nw-card-line">
        <button className="nw-control" disabled={busy}>{busy ? 'Salvando…' : state.selection.length ? 'Atualizar voto' : 'Votar'}</button>
        <small className="nw-note" role="status">{state.selection.length > 0 ? 'Voto registrado' : !state.counts.some(Boolean) && 'Nenhum voto ainda'}</small>
      </div>
    </form>}
    {!poll && state?.kind === 'checklist' && <>
      <p className="nw-note" role="status">{checked.size} de {countItems(card.items)} concluídos</p>
      <progress value={checked.size} max={countItems(card.items)} aria-label="Progresso da lista" />
      <ul className="nw-card-tasks">
        {card.items.map((item, i) => <li key={i}>
          {check(item.text, String(i))}
          {item.subtasks.length > 0 && <ul className="nw-card-sub">
            {item.subtasks.map((subtask, j) => <li key={j}>{check(subtask, `${i}.${j}`)}</li>)}
          </ul>}
        </li>)}
      </ul>
    </>}
    {error && <p role="alert" className="text-err">{error}</p>}
  </section>;
}
