import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type { BacklogRequest } from '../../shared/types';
import { useRequests } from '../hooks/backlog';
import { api } from '../lib/api';
import { REQUEST_STATUS, sortRequests } from '../lib/backlog';
import { formatAgo } from '../lib/format';

const DEFAULT_PROJECT = 'agent-hub';

const field =
  'rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none placeholder:text-white/30 focus:border-acc-40';

function RequestForm({ projects, onCreated }: { projects: string[]; onCreated(request: BacklogRequest): void }) {
  const [project, setProject] = useState(DEFAULT_PROJECT);
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [priority, setPriority] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (title.trim().length < 3) return setError('Dê um título de pelo menos 3 letras.');
    if (!project.trim()) return setError('Diga de qual projeto é.');
    setBusy(true);
    setError(null);
    try {
      const created = await api.createRequest({ project: project.trim(), title: title.trim(), brief: brief.trim(), priority });
      setTitle('');
      setBrief('');
      onCreated(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="glass flex flex-col gap-4 p-5" aria-label="Novo pedido">
      <div>
        <p className="eyebrow">Novo pedido</p>
        <p className="mt-1 text-sm text-white/60">
          Pode vir incompleto: o Tasks detalha com o Tech-lead e só pergunta a você o que eles não conseguirem decidir.
        </p>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-white/60">Título</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="O que precisa ser feito" className={field} />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-white/60">Detalhes</span>
        <textarea
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          rows={5}
          maxLength={20_000}
          placeholder="Contexto, links, como saber que ficou pronto… o que você souber"
          className={`${field} resize-y`}
        />
      </label>

      <div className="flex flex-wrap gap-4">
        <label className="flex min-w-48 flex-1 flex-col gap-1.5">
          <span className="text-sm text-white/60">Projeto</span>
          <input value={project} onChange={(e) => setProject(e.target.value)} list="backlog-projects" maxLength={80} className={`${field} font-mono text-sm`} />
          <datalist id="backlog-projects">
            {projects.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm text-white/60">Prioridade</span>
          <select value={priority} onChange={(e) => setPriority(Number(e.target.value))} className={field}>
            <option value={1}>1 · primeiro</option>
            <option value={2}>2</option>
            <option value={3}>3 · normal</option>
            <option value={4}>4</option>
            <option value={5}>5 · quando der</option>
          </select>
        </label>
      </div>

      {error && (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      )}

      <div>
        <button type="submit" disabled={busy} className="rounded-[9px] border border-acc-40 bg-acc-faint px-4 py-2 text-sm text-white disabled:opacity-40">
          Registrar pedido
        </button>
      </div>
    </form>
  );
}

function RequestRow({ request }: { request: BacklogRequest }) {
  const status = REQUEST_STATUS[request.status];
  const waiting = request.status === 'needs_input';
  return (
    <li>
      <Link
        to={`/backlog/${request.id}`}
        className={`glass flex flex-col gap-1.5 px-4 py-3 transition-colors hover:border-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc ${waiting ? 'border-acc-40' : ''}`}
      >
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="meta">{request.id}</span>
          <span className="min-w-0 flex-1 break-words">{request.title}</span>
          <span className={`meta ${status.cls}`}>{status.label}</span>
        </div>
        {waiting && request.question && <p className="text-sm text-white/80">{request.question}</p>}
        {request.status === 'failed' && request.failure && <p className="text-sm text-err">{request.failure}</p>}
        <p className="meta">
          {request.project} · prioridade {request.priority} · {formatAgo(request.createdAt)}
        </p>
      </Link>
    </li>
  );
}

/** Where the owner hands work to the team, and sees what the team asked back. */
export function BacklogView() {
  const requests = useRequests();
  const navigate = useNavigate();
  const projects = [...new Set([DEFAULT_PROJECT, ...requests.data.map((r) => r.project)])].sort();
  const sorted = sortRequests(requests.data);
  const waiting = requests.data.filter((r) => r.status === 'needs_input').length;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="eyebrow">Equipe</p>
        <h1 className="text-3xl font-bold tracking-[-0.015em]">Backlog</h1>
        <p className="meta mt-1">
          {requests.data.length} {requests.data.length === 1 ? 'pedido' : 'pedidos'}
          {waiting > 0 && <span className="text-acc"> · {waiting} esperando você</span>}
        </p>
      </div>

      <RequestForm projects={projects} onCreated={(r) => navigate(`/backlog/${r.id}`)} />

      {requests.error && <p className="glass px-4 py-3 text-err">{requests.error}</p>}
      {requests.loading && <p className="meta">carregando…</p>}
      {!requests.loading && !requests.error && sorted.length === 0 && <p className="meta">Nenhum pedido ainda.</p>}

      <ul className="flex flex-col gap-2" aria-label="Pedidos">
        {sorted.map((r) => (
          <RequestRow key={r.id} request={r} />
        ))}
      </ul>
    </div>
  );
}
