import { Inbox, Kanban, LayoutGrid, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, matchPath, NavLink, useLocation } from 'react-router';
import { NO_SEGMENT, type AgentSummary, type Segment } from '../../shared/types';
import { useAgents } from '../hooks/agents';
import { useFleetSocket } from '../hooks/fleet-socket';
import { useSegments } from '../hooks/segments';
import { groupBySegment } from '../lib/segments';
import { SegmentIcon } from './SegmentIcon';

const COLLAPSED_KEY = 'ah-side-collapsed';

/** Which sidebar item the page belongs to: the agent page highlights the agent's segment. */
export function currentItem(pathname: string, segments: Segment[], agents: AgentSummary[]): string | null {
  if (pathname === '/') return 'home';
  const segment = matchPath('/s/:segment', pathname);
  if (segment) return segment.params.segment ?? null;
  const agent = matchPath('/agents/:slug', pathname);
  const found = agent && agents.find((a) => a.slug === agent.params.slug);
  if (!found) return null;
  return segments.find((s) => s.id === found.segmentId)?.slug ?? NO_SEGMENT;
}

/** Shown only while the realtime socket is down. */
function ConnectionBadge({ collapsed }: { collapsed: boolean }) {
  if (collapsed) return <span role="img" aria-label="reconectando" title="reconectando" className="mx-auto size-2 rounded-full bg-err" />;
  return (
    <span className="meta inline-flex items-center gap-2 pl-2" title="Reconectando…">
      <span aria-hidden className="size-2 rounded-full bg-err" />
      reconectando
    </span>
  );
}

function ItemBody({ lead, label, collapsed, working = 0, count }: { lead: ReactNode; label: string; collapsed: boolean; working?: number; count?: number }) {
  return (
    <>
      <span className="relative inline-flex">
        {lead}
        {collapsed && working > 0 && <span aria-hidden className="absolute top-0.5 -right-0.75 size-2 rounded-full bg-ok ring-2 ring-bg" />}
      </span>
      {!collapsed && (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate">{label}</span>
          {working > 0 && (
            <span className="meta inline-flex shrink-0 items-center gap-1.5 text-2xs" title={`${working} trabalhando`}>
              <span aria-hidden className="size-1.5 rounded-full bg-ok" />
              ao vivo
            </span>
          )}
        </span>
      )}
      {!collapsed && count !== undefined && <span className="meta text-white/40">{count}</span>}
    </>
  );
}

const plainIcon = (icon: ReactNode) => <span className="inline-flex w-7 justify-center">{icon}</span>;

/**
 * Collapsible app sidebar: wordmark, Segmentos, one item per segment ("ao vivo"
 * while someone in it works), then the team screens. It remembers being collapsed.
 */
export function Sidebar() {
  const agents = useAgents();
  const segments = useSegments();
  const { connected } = useFleetSocket();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1');
  useEffect(() => localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'), [collapsed]);

  const current = currentItem(pathname, segments.data, agents.data);
  const item = `ah-side-item ${collapsed ? 'justify-center p-1' : ''}`;
  const toggle = collapsed ? 'Expandir menu' : 'Recolher menu';

  return (
    <nav aria-label="Navegação" className={`ah-side ${collapsed ? 'w-17' : 'w-62'}`}>
      <div className={`flex min-h-8 items-center gap-2 ${collapsed ? 'justify-center' : 'justify-between'}`}>
        {!collapsed && (
          <Link to="/" className="pl-2 text-wordmark font-light tracking-logo whitespace-nowrap text-white">
            Agent Hub
          </Link>
        )}
        <button type="button" onClick={() => setCollapsed((c) => !c)} aria-label={toggle} aria-expanded={!collapsed} title={toggle} className="ah-btn ah-btn--ghost text-white/60">
          {collapsed ? <PanelLeftOpen className="size-4" strokeWidth={2} aria-hidden /> : <PanelLeftClose className="size-4" strokeWidth={2} aria-hidden />}
        </button>
      </div>

      <div className="flex flex-col gap-0.5">
        <Link to="/" className={item} aria-current={current === 'home' ? 'page' : undefined} title={collapsed ? 'Segmentos' : undefined}>
          <ItemBody lead={plainIcon(<LayoutGrid className="size-4" strokeWidth={2} aria-hidden />)} label="Segmentos" collapsed={collapsed} />
        </Link>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {!collapsed && <p className="eyebrow mb-1.5 pl-2">Frota</p>}
        {groupBySegment(segments.data, agents.data).map((g) => {
          const name = g.segment?.name ?? 'Sem segmento';
          const working = g.agents.filter((a) => a.status === 'working').length;
          return (
            <Link key={g.slug} to={`/s/${g.slug}`} className={item} aria-current={current === g.slug ? 'page' : undefined} title={collapsed ? name : undefined}>
              <ItemBody
                lead={<SegmentIcon icon={g.segment?.icon ?? null} size="sm" active={working > 0} />}
                label={name}
                collapsed={collapsed}
                working={working}
                count={g.agents.length}
              />
            </Link>
          );
        })}
      </div>

      <nav aria-label="Equipe" className="flex flex-col gap-0.5">
        {!collapsed && <p className="eyebrow mb-1.5 pl-2">Equipe</p>}
        <NavLink to="/backlog" className={item} title={collapsed ? 'Backlog' : undefined}>
          <ItemBody lead={plainIcon(<Inbox className="size-4" strokeWidth={2} aria-hidden />)} label="Backlog" collapsed={collapsed} />
        </NavLink>
        <NavLink to="/board" className={item} title={collapsed ? 'Quadro' : undefined}>
          <ItemBody lead={plainIcon(<Kanban className="size-4" strokeWidth={2} aria-hidden />)} label="Quadro" collapsed={collapsed} />
        </NavLink>
      </nav>

      {!connected && <ConnectionBadge collapsed={collapsed} />}
    </nav>
  );
}
