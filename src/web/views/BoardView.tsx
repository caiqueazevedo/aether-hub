import { ArrowRight, Columns3, List, Plus, SlidersHorizontal, SquareKanban } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { BoardTask } from '../../shared/types';
import { AGENT_ICON_COMPONENTS } from '../components/AgentIcon';
import { useTasks } from '../hooks/backlog';
import { api } from '../lib/api';
import { AREA_AGENT, blockedTasks, boardColumns, SOURCE_AGENT, STATUS_LABEL } from '../lib/backlog';
import { LoadingRows, SearchField, Sheet } from './WorkspaceParts';
import { formatCost } from '../lib/format';
import type { AgentIcon } from '../../shared/types';

/** A chip for an agent acting on the task: a specialist (its area) or its source (security, architect). */
function AgentChip({ icon, label }: { icon: string; label: string }) {
  const Icon = AGENT_ICON_COMPONENTS[icon as AgentIcon];
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2 py-0.5 text-xs text-white/80">
      {Icon && <Icon className="size-3" strokeWidth={2} aria-hidden />}
      {label}
    </span>
  );
}

/** The agents working a task: its areas' specialists, plus the ops source when it came from one. */
function agentsOf(task: BoardTask): { icon: string; label: string }[] {
  const chips = task.areas.map((a) => AREA_AGENT[a]).filter(Boolean);
  const source = task.source ? SOURCE_AGENT[task.source] : undefined;
  return source ? [source, ...chips] : chips;
}


const hues: Record<string, string> = {
  backlog: '#a2aec9', todo: '#f9cd8a', developing: '#b79afa', testing: '#93cfff',
  deploy: '#f7a9d3', done: '#83d5b2', blocked: '#ffbe79',
};

function TaskCard({ task, onChange }: { task: BoardTask; onChange(task: BoardTask): void }) {
  const [editing, setEditing] = useState(false);
  const [priority, setPriority] = useState(task.priority);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agents = agentsOf(task);
  const blocked = task.status === 'blocked';
  const canOrder = task.status === 'backlog';

  async function patch(change: { priority?: number; status?: 'backlog' }) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.patchTask(task.id, change);
      setEditing(false);
      onChange(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li id={task.id} tabIndex={-1} className="nw-task nw-card">
      <p className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono font-bold text-acc-strong">{task.id}</span>
        <span className="nw-note">P{task.priority}</span>
        <SquareKanban aria-hidden className="ml-auto size-4 text-[var(--stage)]" />
      </p>
      <h3 className="font-bold">{task.title}</h3>
      <p className="nw-note">{task.project}{task.complexity != null && ` · complexidade ${task.complexity}`}</p>
      {(agents.length > 0 || task.design.length > 0) && (
        <p className="flex flex-wrap gap-1">
          {agents.map((a) => <AgentChip key={a.label} icon={a.icon} label={a.label} />)}
          {task.design.length > 0 && <span className="rounded bg-acc-faint px-1.5 text-xs text-acc-strong">design</span>}
        </p>
      )}
      {STATUS_LABEL[task.status] && <p className="nw-warning font-bold">{STATUS_LABEL[task.status]}</p>}
      {blocked && task.blockedReason && <p>{task.blockedReason}</p>}
      {(task.costUsd > 0 || task.pr || task.requestId) && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs">
          {task.costUsd > 0 && <span>{formatCost(task.costUsd)}</span>}
          {task.pr && <a className="nw-link" href={task.pr} target="_blank" rel="noreferrer">PR</a>}
          {task.requestId && <Link className="nw-link" to={`/backlog/${task.requestId}`}>{task.requestId}</Link>}
        </p>
      )}
      <div className="nw-switches">
        <button type="button" className="nw-link" aria-haspopup="dialog" onClick={() => { setPriority(task.priority); setEditing(true); }}>
          {canOrder ? 'Mover' : 'Detalhes'} <ArrowRight aria-hidden className="size-3.5" />
        </button>
        {blocked && <button type="button" className="nw-control" disabled={busy} onClick={() => void patch({ status: 'backlog' })}>Voltar para o backlog</button>}
      </div>
      {!editing && error && <p role="alert" className="text-err">{error}</p>}
      {editing && (
        <Sheet locked={busy} title={`${task.id} · ${task.title}`} onClose={() => { setEditing(false); setError(null); }}>
          <div className="grid gap-3">
            <p className="nw-note">{task.project} · Prioridade {task.priority}</p>
            {task.brief && <p className="whitespace-pre-wrap">{task.brief}</p>}
            {task.branch && <p className="nw-note font-mono">{task.branch}</p>}
            {!!task.criteria.length && <div><h3 className="font-bold">Critérios de aceite</h3>
              <ul className="list-disc pl-4">{task.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul></div>}
            {!!task.design.length && <div><h3 className="font-bold">Referências de design</h3>
              <ul>{task.design.map((ref, i) => <li key={i}>{ref}</li>)}</ul></div>}
            {canOrder ? (
              <form className="grid gap-3" onSubmit={(e) => {e.preventDefault(); void patch({priority});}}>
                <label className="grid gap-1">Mover no backlog
                  <select className="nw-field" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
                    {[1,2,3,4,5].map((n) => <option key={n} value={n}>Prioridade {n}{n === 1 ? ' · maior' : n === 5 ? ' · menor' : ''}</option>)}
                  </select>
                </label>
                <button type="submit" className="nw-control nw-primary" disabled={busy || priority === task.priority}>Salvar prioridade</button>
              </form>
            ) : blocked ? (
              <button type="button" className="nw-control nw-primary" disabled={busy} onClick={() => void patch({ status: 'backlog' })}>Voltar para o backlog</button>
            ) : <p className="nw-note">A equipe atualiza esta etapa automaticamente.</p>}
            {error && <p role="alert" className="text-err">{error}</p>}
          </div>
        </Sheet>
      )}
    </li>
  );
}

export function BoardView() {
  const tasks = useTasks();
  const [view, setView] = useState<'board' | 'list' | null>(null);
  const [filters, setFilters] = useState(false);
  const [term, setTerm] = useState('');
  const [project, setProject] = useState('');
  const [notice, setNotice] = useState('');
  const { hash, key } = useLocation();
  const [narrow, setNarrow] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 47.99rem)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia('(max-width: 47.99rem)');
    const change = () => setNarrow(mq.matches);
    mq.addEventListener('change', change);
    return () => mq.removeEventListener('change', change);
  }, []);
  const mode = view ?? (narrow ? 'list' : 'board');
  const projects = [...new Set(tasks.data.map((t) => t.project))].sort();
  const active = Boolean(term.trim() || project);
  const visible = tasks.data.filter((t) => (!project || t.project === project) &&
    `${t.id} ${t.title} ${t.project} ${t.areas.join(' ')}`.toLowerCase().includes(term.trim().toLowerCase()));
  const columns = boardColumns(visible);
  const blocked = blockedTasks(visible);

  function reset() {
    setProject('');
    setTerm('');
  }

  useEffect(() => {
    if (hash) reset();
  }, [key, hash]);

  useEffect(() => {
    if (!hash || tasks.loading) return;
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById(hash.slice(1));
      card?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      card?.focus({preventScroll: true});
    });
    return () => cancelAnimationFrame(frame);
  }, [key, hash, tasks.loading]);

  function changed(task: BoardTask) {
    tasks.replace(task);
    setNotice(`${task.id} · Backlog · prioridade ${task.priority}`);
    requestAnimationFrame(() => document.getElementById(task.id)?.focus());
  }

  return (
    <div className="nw-page">
      <header className="nw-heading">
        <h1>Quadro</h1>
        <Link to="/backlog" className="nw-control nw-primary"><Plus className="size-4" aria-hidden /> Novo pedido</Link>
      </header>
      <div className="nw-switches" role="group" aria-label="Visualização">
        <button type="button" className="nw-control" aria-pressed={mode === 'board'} onClick={() => setView('board')}><Columns3 className="size-4" aria-hidden /> Quadro</button>
        <button type="button" className="nw-control" aria-pressed={mode === 'list'} onClick={() => setView('list')}><List className="size-4" aria-hidden /> Lista</button>
        <button type="button" className="nw-control" aria-expanded={filters} onClick={() => setFilters(!filters)}>
          <SlidersHorizontal className="size-4" aria-hidden /> Filtros{active ? ' ativos' : ''}
        </button>
        <span className="nw-note ml-auto">{active && `${visible.length} de `}{tasks.data.length} {tasks.data.length === 1 ? 'tarefa' : 'tarefas'}</span>
      </div>
      {filters && (
        <div className="nw-filters">
          <SearchField label="Buscar título, ID ou área" value={term} onChange={setTerm} />
          <select className="nw-field" aria-label="Projeto" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Todos os projetos</option>
            {projects.map((p) => <option key={p}>{p}</option>)}
          </select>
          <button type="button" className="nw-link" onClick={reset}>Limpar filtros</button>
        </div>
      )}
      {tasks.error && <p className="text-err" role="alert">{tasks.error} <button className="nw-link" onClick={tasks.reload}>Tentar novamente</button></p>}
      {tasks.loading ? <LoadingRows label="Carregando tarefas" /> : (
        <>
          {notice && <p className="nw-note" role="status">{notice}</p>}
          {active && !visible.length && <p role="status">Nenhuma tarefa encontrada. <button className="nw-link" onClick={reset}>Limpar filtros</button></p>}
          {blocked.length > 0 && (
            <section aria-label="Bloqueadas" className="nw-blocked">
              <h2 className="nw-warning mb-2 font-semibold">Bloqueadas · {blocked.length}</h2>
              <ul className="nw-blocked-list">{blocked.map((t) => <TaskCard key={t.id} task={t} onChange={changed} />)}</ul>
            </section>
          )}
          <div className={mode === 'board' ? 'nw-board' : 'nw-list'} tabIndex={mode === 'board' ? 0 : undefined} role="group" aria-label="Etapas das tarefas">
            {columns.map((col) => (
              <section key={col.key} aria-label={col.title} style={{ '--stage': hues[col.key] } as React.CSSProperties}>
                <h2><span>{col.title}</span> <span className="nw-note">{col.tasks.length}</span></h2>
                {col.tasks.length === 0 ? <p className="nw-note py-2">Nada aqui.</p> :
                  <ul>{col.tasks.map((t) => <TaskCard key={t.id} task={t} onChange={changed} />)}</ul>}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
