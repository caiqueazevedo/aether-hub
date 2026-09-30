import { useState, type ReactNode } from 'react';
import type { AgentStatus, AgentSummary } from '../../shared/types';
import { AgentGraph, PANEL_INSET } from '../components/AgentGraph';

type StatusFilter = 'all' | AgentStatus;

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'working', label: 'Trabalhando' },
  { value: 'online', label: 'Online' },
  { value: 'offline', label: 'Offline' },
];

/**
 * The agents of one segment on the graph, with the status and project filters
 * over it and a side panel on the right. The page around it (SegmentView) owns
 * the header, decides which agents come in and what the panel shows.
 */
export function SegmentGraph({
  agents,
  selected,
  onSelect,
  panel,
}: {
  agents: AgentSummary[];
  selected: string | null;
  onSelect(slug: string | null): void;
  panel: ReactNode;
}) {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [project, setProject] = useState('all');

  const projects = [...new Set(agents.map((a) => a.project).filter(Boolean))].sort();
  const shown = (a: AgentSummary) => (filter === 'all' || a.status === filter) && (project === 'all' || a.project === project);

  return (
    <>
      <AgentGraph agents={agents} shown={shown} selected={selected} onSelect={onSelect} insetRight={panel ? PANEL_INSET : 0}>
        <div className="absolute top-3.5 left-4 flex items-center gap-2.5">
          <div className="ah-pills" role="group" aria-label="Filtrar por status">
            {FILTERS.map((f) => (
              <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)} className="ah-seg-btn ah-seg-btn--sm">
                {f.label}
              </button>
            ))}
          </div>
          {projects.length > 1 && (
            <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Filtrar por projeto" className="ah-select rounded-full px-2.5 py-1.5 font-mono text-2xs leading-4 text-white/60">
              <option value="all">Todos os projetos</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </div>
        {!panel && <span className="meta pointer-events-none absolute top-4.5 right-5 text-2xs text-white/30">clique em um agente para ver os detalhes</span>}
      </AgentGraph>

      {panel && <div className="absolute top-3.5 right-4 bottom-3.5 flex w-[min(340px,calc(100%-32px))] flex-col overflow-y-auto">{panel}</div>}
    </>
  );
}
