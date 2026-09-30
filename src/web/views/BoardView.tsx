import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { BoardTask } from '../../shared/types';
import { useTasks } from '../hooks/backlog';
import { api } from '../lib/api';
import { AREA_LABEL, boardColumns } from '../lib/backlog';
import { formatCost } from '../lib/format';

function TaskCard({ task, onChange }: { task: BoardTask; onChange(task: BoardTask): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = task.status === 'in_progress';

  async function unblock() {
    setBusy(true);
    setError(null);
    try {
      onChange(await api.patchTask(task.id, { status: 'backlog' }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <li id={task.id} className={`glass flex scroll-mt-4 flex-col gap-2 p-4 ${active ? 'border-acc-40' : ''}`}>
      <p className="meta flex flex-wrap gap-x-2">
        <span className="text-white/80">{task.id}</span>
        <span>{task.project}</span>
        {task.complexity !== null && <span>complexidade {task.complexity}</span>}
        <span>p{task.priority}</span>
      </p>
      <p className="break-words text-sm text-white">{task.title}</p>
      {(task.areas.length > 0 || task.design.length > 0) && (
        <p className="meta flex flex-wrap items-center gap-2">
          {task.areas.length > 0 && <span>{task.areas.map((a) => AREA_LABEL[a] ?? a).join(' + ')}</span>}
          {task.design.length > 0 && (
            <span className="rounded-full border border-acc-40 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-acc" title={task.design.join('\n')}>
              design
            </span>
          )}
        </p>
      )}
      {task.status === 'blocked' && task.blockedReason && <p className="break-words text-sm text-err">{task.blockedReason}</p>}
      <p className="meta flex flex-wrap gap-x-3">
        {task.costUsd > 0 && <span>{formatCost(task.costUsd)}</span>}
        {task.pr ? (
          <a href={task.pr} target="_blank" rel="noreferrer" className="underline hover:text-white">
            PR
          </a>
        ) : (
          task.branch && <span className="break-all">{task.branch}</span>
        )}
        {task.requestId && (
          <Link to={`/backlog/${task.requestId}`} className="hover:text-white">
            {task.requestId}
          </Link>
        )}
      </p>
      {task.status === 'blocked' && (
        <button
          type="button"
          onClick={() => void unblock()}
          disabled={busy}
          className="self-start rounded-[9px] border border-white/10 px-3 py-1.5 text-sm text-white/80 hover:border-white/25 disabled:opacity-40"
        >
          Voltar para o backlog
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      )}
    </li>
  );
}

/** The team's board: what it will take next, what it is on, what stopped, what it delivered. */
export function BoardView() {
  const tasks = useTasks();
  const columns = boardColumns(tasks.data);
  const { hash } = useLocation();

  // A link from a request (/board#T-012) lands on its card once the board has loaded.
  useEffect(() => {
    if (hash && !tasks.loading) document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'center' });
  }, [hash, tasks.loading]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Equipe</p>
          <h1 className="text-3xl font-bold tracking-[-0.015em]">Quadro</h1>
          <p className="meta mt-1">
            {tasks.data.length} {tasks.data.length === 1 ? 'tarefa' : 'tarefas'}
          </p>
        </div>
        <Link to="/backlog" className="glass px-3 py-2 text-sm text-white/80 hover:border-white/25 hover:text-white">
          Novo pedido
        </Link>
      </div>

      {tasks.error && <p className="glass px-4 py-3 text-err">{tasks.error}</p>}
      {tasks.loading && <p className="meta">carregando…</p>}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {columns.map((col) => (
          <section key={col.key} aria-label={col.title} className="flex min-w-0 flex-col gap-3">
            <p className="eyebrow">
              {col.title} <span className="meta">{col.tasks.length}</span>
            </p>
            {col.tasks.length === 0 ? (
              <p className="meta">Nada aqui.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {col.tasks.map((t) => (
                  <TaskCard key={t.id} task={t} onChange={tasks.replace} />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
