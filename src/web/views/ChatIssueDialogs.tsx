import { useId, useRef, useState, type FormEvent } from 'react';
import type { ChatIssue, ChatIssueAttachment, NewChatIssueInput } from '../../shared/types';
import { formatBytes } from '../lib/chat';
import { IssueText } from './IssueReferences';
import { Sheet } from './WorkspaceParts';

const priorities = { low: 'Baixa', normal: 'Normal', high: 'Alta', urgent: 'Urgente' };
const types = { task: 'Tarefa', bug: 'Bug', improvement: 'Melhoria', feature: 'Funcionalidade' };
const statuses = { open: 'Aberta', in_progress: 'Em progresso', done: 'Concluída', blocked: 'Bloqueada' };
const maxFiles = 10;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);
type Option = { id: string; name: string };

function FilePicker({ count, disabled, onPick }: {
  count: number; disabled: boolean; onPick(files: File[]): void;
}) {
  const [error, setError] = useState('');
  return <>
    <label className="nw-room-title-field">Anexar imagens ou arquivos
      <input type="file" multiple className="min-w-0 w-full" disabled={disabled || count >= maxFiles}
        onChange={e => {
          const picked = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          if (picked.length + count > maxFiles) return setError('Cada issue aceita até 10 arquivos.');
          const invalid = picked.find(file => !file.size || file.size > 25 * 1024 * 1024);
          if (invalid) return setError(invalid.name + ': selecione um arquivo não vazio de até 25 MiB.');
          setError('');
          if (picked.length) onPick(picked);
        }} />
    </label>
    <span className="nw-note">{count} de {maxFiles} arquivos · Até 25 MiB por arquivo</span>
    {error && <p role="alert" className="text-err">{error}</p>}
  </>;
}

export function IssueCreateDialog({ projects, assignees, onCreate, onClose }: {
  projects: Option[]; assignees: Option[]; onCreate(input: NewChatIssueInput, files: File[]): Promise<void>; onClose(): void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const roster = useId();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending.current) return;
    const data = new FormData(e.currentTarget);
    const field = (key: string) => String(data.get(key) ?? '').trim();
    const title = field('title');
    if (!title) return setError('Informe o título da issue.');
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onCreate({
        title, description: field('description'),
        type: field('type') as NewChatIssueInput['type'],
        priority: field('priority') as NewChatIssueInput['priority'],
        assignee: field('assignee') || null, projectId: field('projectId') || null,
        dueAt: field('dueAt') ? new Date(field('dueAt')).getTime() : null,
      }, files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar a issue.');
      pending.current = false;
      setBusy(false);
    }
  }

  return <Sheet title="Nova issue" onClose={onClose} locked={busy}>
    <form onSubmit={save}>
      <fieldset disabled={busy} className="nw-room-form min-w-0 [overflow-wrap:anywhere]">
        <label className="nw-room-title-field">Título
          <input className="nw-room-title" name="title" required maxLength={160} />
        </label>
        <label className="nw-room-title-field">Descrição
          <textarea className="nw-room-title" name="description" rows={4} maxLength={16000} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="nw-room-title-field">Tipo
            <select className="nw-room-title" name="type" defaultValue="task">
              {Object.entries(types).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
          <label className="nw-room-title-field">Prioridade
            <select className="nw-room-title" name="priority" defaultValue="normal">
              {Object.entries(priorities).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
        </div>
        <label className="nw-room-title-field">Projeto
          <select className="nw-room-title min-w-0" name="projectId">
            <option value="">Sem projeto</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="nw-room-title-field">Responsável
          <input className="nw-room-title" name="assignee" list={roster} maxLength={120} placeholder="Não atribuído" />
          <datalist id={roster}>
            {assignees.map(a => <option key={a.id} value={a.name} />)}
          </datalist>
        </label>
        <label className="nw-room-title-field">Prazo
          <input className="nw-room-title min-w-0" name="dueAt" type="datetime-local" />
        </label>
        <FilePicker count={files.length} disabled={busy} onPick={picked => setFiles([...files, ...picked])} />
        {files.map((file, i) => <div key={i} className="flex items-center justify-between gap-2">
          <span>{file.name} · {formatBytes(file.size)}</span>
          <button type="button" className="nw-control" aria-label={'Remover ' + file.name}
            onClick={() => setFiles(files.filter((_, index) => i !== index))}>Remover</button>
        </div>)}
        {error && <p role="alert" className="text-err">{error}</p>}
        <div className="nw-chat-actions">
          <button type="submit" className="nw-control nw-primary">{busy ? 'Criando…' : 'Criar issue'}</button>
        </div>
      </fieldset>
    </form>
  </Sheet>;
}

const date = (value: number) => new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export function IssueDetailDialog({ issue, error, onRetry, onClose, onAttach, attachmentUrl, uploadError }: {
  issue?: ChatIssue; error?: string; onRetry?(): void; onClose(): void;
  onAttach?(files: File[]): Promise<void>; attachmentUrl(a: ChatIssueAttachment): string; uploadError?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function attach(files: File[]) {
    if (busy || !onAttach) return;
    setBusy(true);
    setProblem('');
    try {
      await onAttach(files);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Não foi possível enviar os anexos.');
    } finally {
      setBusy(false);
    }
  }
  return <Sheet title={issue ? '#ISS-' + issue.id : 'Issue'} onClose={onClose} locked={busy}>
    <div className="nw-room-form [overflow-wrap:anywhere]">
      {error && <div role="alert">{error} {onRetry && <button className="nw-control" onClick={onRetry}>Tentar novamente</button>}</div>}
      {!issue && !error && <p role="status">Carregando issue…</p>}
      {issue && <>
        <h3 className="font-bold"><IssueText text={issue.title} /></h3>
        <div className="whitespace-pre-wrap"><IssueText text={issue.description || 'Sem descrição.'} /></div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>Status</dt><dd>{statuses[issue.status]}{issue.blockingDecisions ? ` · ${issue.blockingDecisions} ${issue.blockingDecisions === 1 ? 'decisão pendente' : 'decisões pendentes'}` : ''}</dd>
          <dt>Tipo</dt><dd>{types[issue.type]}</dd>
          <dt>Prioridade</dt><dd>{priorities[issue.priority]}</dd>
          <dt>Projeto</dt><dd>{issue.project?.name ?? 'Sem projeto'}</dd>
          <dt>Aberta por</dt><dd>{issue.author.name} ({issue.author.kind === 'agent' ? 'agente' : 'pessoa'})</dd>
          <dt>Responsável</dt><dd>{issue.assignee ?? 'Não atribuído'}</dd>
          <dt>Criação</dt><dd>{date(issue.createdAt)}</dd>
          <dt>Atualização</dt><dd>{date(issue.updatedAt)}</dd>
          <dt>Prazo</dt><dd>{issue.dueAt == null ? 'Sem prazo' : date(issue.dueAt)}</dd>
        </dl>
        <h3 className="font-bold">Anexos ({issue.attachments.length})</h3>
        {issue.attachments.map(a => {
          const url = attachmentUrl(a);
          return <a key={a.id} href={url} download={a.name} className="flex items-center gap-2">
            {imageTypes.has(a.contentType) && <img src={url} alt="" loading="lazy" className="size-16 object-contain" />}
            <span><span className="underline">{a.name}</span> · {formatBytes(a.size)}<br />
              <span className="nw-note">{date(a.createdAt)}</span></span>
          </a>;
        })}
        {onAttach && <FilePicker count={issue.attachments.length} disabled={busy} onPick={attach} />}
        {busy && <p role="status">Enviando anexos…</p>}
        {(problem || uploadError) && <p role="alert" className="text-err">{problem || uploadError}</p>}
      </>}
    </div>
  </Sheet>;
}
