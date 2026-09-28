import { Bot, Terminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { AgentStatus, AgentSummary } from '../../shared/types';
import { Controls } from '../components/Controls';
import { StatusDot } from '../components/StatusDot';
import { useAgents } from '../hooks/agents';
import { formatAgo, formatCost } from '../lib/format';

type StatusFilter = 'all' | AgentStatus;

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'working', label: 'Trabalhando' },
  { value: 'online', label: 'Online' },
  { value: 'offline', label: 'Offline' },
];

function AgentCard({ agent, onChange }: { agent: AgentSummary; onChange(a: AgentSummary): void }) {
  const Icon = agent.kind === 'claude-code' ? Terminal : Bot;
  const doing = agent.status === 'working' && agent.lastEvent ? agent.lastEvent.message : null;

  return (
    <article
      className={`glass relative flex min-w-0 flex-col gap-4 p-5 transition-colors hover:border-white/25 ${agent.status === 'working' ? 'border-acc-40' : ''}`}
    >
      {/* Stretched link: the whole card opens the agent, while the controls stay real buttons outside the anchor. */}
      <Link to={`/agents/${agent.slug}`} className="absolute inset-0 rounded-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc" aria-label={`Abrir ${agent.name}`} />
      <div className="flex items-start gap-3">
        <span className="rounded-[9px] border border-white/10 p-2">
          <Icon className="size-5 text-white/80" strokeWidth={2} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold tracking-[-0.015em]">{agent.name}</p>
          <p className="eyebrow mt-1">
            {agent.project || 'sem projeto'} · {agent.kind === 'claude-code' ? 'Claude Code' : 'runtime'}
          </p>
        </div>
        <StatusDot status={agent.status} paused={agent.paused} />
      </div>

      <p className="min-h-10 break-words text-sm text-white/60">
        {doing ? (
          <>
            <span className="text-white/40">Fazendo agora: </span>
            <span className="text-white/80">{doing}</span>
          </>
        ) : agent.lastEvent ? (
          <span className="meta">
            Último sinal {formatAgo(agent.lastEvent.ts)}: {agent.lastEvent.message}
          </span>
        ) : (
          <span className="meta">Ainda não reportou nada.</span>
        )}
      </p>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <dl className="flex gap-5">
          <div>
            <dt className="eyebrow">Hoje</dt>
            <dd className="meta text-white/80">{agent.today.runs} runs</dd>
          </div>
          <div>
            <dt className="eyebrow">Falhas</dt>
            <dd className={`meta ${agent.today.failures ? 'text-err' : 'text-white/80'}`}>{agent.today.failures}</dd>
          </div>
          <div>
            <dt className="eyebrow">Custo</dt>
            <dd className="meta text-white/80">{formatCost(agent.today.costUsd)}</dd>
          </div>
        </dl>
        <div className="relative z-10">
          <Controls agent={agent} onChange={onChange} compact />
        </div>
      </div>
    </article>
  );
}

export function FleetView() {
  const { data: agents, error, loading, replace } = useAgents();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [project, setProject] = useState('all');

  const projects = useMemo(() => [...new Set(agents.map((a) => a.project).filter(Boolean))].sort(), [agents]);
  const shown = agents.filter((a) => (filter === 'all' || a.status === filter) && (project === 'all' || a.project === project));
  const counts = {
    working: agents.filter((a) => a.status === 'working').length,
    online: agents.filter((a) => a.status === 'online').length,
    offline: agents.filter((a) => a.status === 'offline').length,
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Frota</p>
          <h1 className="text-3xl font-bold tracking-[-0.015em]">Agentes</h1>
          <p className="meta mt-1">
            {counts.working} trabalhando · {counts.online} online · {counts.offline} offline
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="glass flex p-1" role="group" aria-label="Filtrar por status">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={`rounded-[9px] px-3 py-1 text-sm ${filter === f.value ? 'bg-acc-faint text-white' : 'text-white/60 hover:text-white'}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          {projects.length > 1 && (
            <select
              value={project}
              onChange={(e) => setProject(e.target.value)}
              aria-label="Filtrar por projeto"
              className="glass bg-black px-3 py-1 text-sm text-white/80"
            >
              <option value="all">Todos os projetos</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && <p className="glass px-4 py-3 text-err">{error}</p>}
      {loading && <p className="meta">carregando…</p>}
      {!loading && agents.length === 0 && !error && (
        <div className="glass px-6 py-12 text-center">
          <p className="text-lg">Nenhum agente registrado.</p>
          <p className="meta mt-1">Registre com POST /api/agents — veja o README.</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((a) => (
          <AgentCard key={a.id} agent={a} onChange={replace} />
        ))}
      </div>
    </div>
  );
}
