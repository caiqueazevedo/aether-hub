import { FolderOpen, Gauge, Inbox, LayoutGrid, MessagesSquare, PanelLeftClose, PanelLeftOpen, PlugZap, SquareKanban } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { AgentSummary, Segment } from '../../shared/types';
import { groupBySegment } from '../lib/segments';
import type { IconComponent } from './glyphs';
import { ICONS } from './SegmentIcon';

const STORAGE_KEY = 'ah-sidebar-collapsed';

/** Remembered per browser; a phone starts collapsed so the page keeps its width. */
function initialCollapsed(): boolean {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) return stored === '1';
  } catch {
    // Storage blocked: fall back to the screen width.
  }
  return typeof matchMedia === 'function' && matchMedia('(max-width: 767px)').matches;
}

interface ItemProps {
  to: string;
  label: string;
  current: boolean;
  collapsed: boolean;
  icon: IconComponent;
  hex?: boolean;
  count?: number;
  working?: number;
}

function Item({ to, label, current, collapsed, icon: Icon, hex = false, count, working = 0 }: ItemProps) {
  return (
    <Link
      to={to}
      aria-current={current ? 'page' : undefined}
      title={collapsed ? label : undefined}
      className={`flex min-h-10 w-full items-center gap-2.5 rounded-[9px] border text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc
        ${collapsed ? 'justify-center p-1' : 'px-2 py-1'}
        ${current ? 'border-acc-40 bg-acc-faint text-white' : 'border-transparent text-white/60 hover:bg-white/5 hover:text-white'}`}
    >
      <span className="relative inline-flex">
        {hex ? (
          <span className={`hex h-8 ${working ? 'hex-working' : ''}`}>
            <Icon className="size-4 text-white/80" strokeWidth={2} aria-hidden />
          </span>
        ) : (
          <span className="inline-flex w-7 justify-center">
            <Icon className="size-4" strokeWidth={2} aria-hidden />
          </span>
        )}
        {collapsed && working > 0 && <span aria-hidden className="absolute top-0.5 -right-[3px] size-2 rounded-full bg-ok shadow-[0_0_0_2px_var(--bg)]" />}
      </span>
      {collapsed ? (
        <span className="sr-only">{label}</span>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 truncate">{label}</span>
            {working > 0 && (
              <span className="meta inline-flex shrink-0 items-center gap-1.5 text-[11px]" title={`${working} trabalhando`}>
                <span aria-hidden className="size-1.5 rounded-full bg-ok" />
                ao vivo
              </span>
            )}
          </span>
          {count !== undefined && <span className="meta text-white/40">{count}</span>}
        </>
      )}
    </Link>
  );
}

/**
 * The app's navigation: wordmark, the team screens, then the fleet — one item
 * per segment, with "ao vivo" while one of its agents works. Collapses to icons.
 */
export function Sidebar({ segments, agents, connected }: { segments: Segment[]; agents: AgentSummary[]; connected: boolean }) {
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const groups = groupBySegment(segments, agents);

  function toggle() {
    setCollapsed((c) => {
      try {
        localStorage.setItem(STORAGE_KEY, c ? '0' : '1');
      } catch {
        // Not remembered; the toggle still works.
      }
      return !c;
    });
  }

  // The agent page highlights its segment.
  const agentSlug = pathname.startsWith('/agents/') ? decodeURIComponent(pathname.split('/')[2] ?? '') : null;
  const agent = agentSlug ? agents.find((a) => a.slug === agentSlug) : undefined;
  const currentSegment = pathname.startsWith('/s/')
    ? decodeURIComponent(pathname.split('/')[2] ?? '')
    : agent
      ? (groups.find((g) => g.agents.includes(agent))?.slug ?? null)
      : null;

  return (
    <nav
      aria-label="Navegação"
      className={`sticky top-0 flex h-screen shrink-0 flex-col gap-5 overflow-hidden border-r border-white/10 bg-[rgb(7_8_15/0.6)] px-3 py-5 backdrop-blur-[24px] backdrop-saturate-[1.4] transition-[width] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] ${collapsed ? 'w-[68px]' : 'w-[248px]'}`}
    >
      <div className={`flex min-h-8 items-center gap-2 ${collapsed ? 'justify-center' : 'justify-between'}`}>
        {!collapsed && (
          <Link to="/" className="pl-2 text-[22px] leading-8 font-light tracking-[-0.04em] whitespace-nowrap text-white">
            Agent Hub
          </Link>
        )}
        <button
          type="button"
          onClick={toggle}
          aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expandir menu' : 'Recolher menu'}
          className="rounded-[9px] p-1.5 text-white/60 hover:bg-white/5 hover:text-white"
        >
          {collapsed ? <PanelLeftOpen className="size-4" strokeWidth={2} aria-hidden /> : <PanelLeftClose className="size-4" strokeWidth={2} aria-hidden />}
        </button>
      </div>

      <div className="flex flex-col gap-0.5">
        <Item to="/" label="Cockpit" icon={Gauge} current={pathname === '/' || pathname === '/execucao'} collapsed={collapsed} />
        <Item to="/segmentos" label="Segmentos" icon={LayoutGrid} current={pathname === '/segmentos'} collapsed={collapsed} />
        <Item to="/backlog" label="Backlog" icon={Inbox} current={pathname.startsWith('/backlog')} collapsed={collapsed} />
        <Item to="/board" label="Quadro" icon={SquareKanban} current={pathname.startsWith('/board')} collapsed={collapsed} />
        <Item to="/chat" label="Chat" icon={MessagesSquare} current={pathname.startsWith('/chat')} collapsed={collapsed} />
        <Item to="/conexoes" label="Conexões" icon={PlugZap} current={pathname.startsWith('/conexoes')} collapsed={collapsed} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {!collapsed && <p className="eyebrow mb-1.5 pl-2">Frota</p>}
        {groups.map((g) => (
          <Item
            key={g.slug}
            to={`/s/${g.slug}`}
            label={g.segment?.name ?? 'Sem segmento'}
            icon={g.segment ? ICONS[g.segment.icon] : FolderOpen}
            hex
            count={g.agents.length}
            working={g.agents.filter((a) => a.status === 'working').length}
            current={currentSegment === g.slug}
            collapsed={collapsed}
          />
        ))}
      </div>

      {!connected && (
        <div className={`flex ${collapsed ? 'justify-center' : 'pl-2'}`}>
          <span className="meta inline-flex items-center gap-2" title="Reconectando…">
            <span aria-hidden className="size-2 rounded-full bg-err" />
            {collapsed ? <span className="sr-only">reconectando</span> : 'reconectando'}
          </span>
        </div>
      )}
    </nav>
  );
}
