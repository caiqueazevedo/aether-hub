import { Bot, Maximize, Minus, Plus, Terminal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { AgentStatus, AgentSummary } from '../../shared/types';
import { Pause } from './glyphs';

const STATUS_LABEL: Record<AgentStatus, string> = { working: 'trabalhando', online: 'online', offline: 'offline' };

/** Scene margins above the first row and below the last, in scene px. */
const TOP = 80;
const BOTTOM = 130;
/** Width the right-hand panel takes over the canvas when it is open. */
export const PANEL_INSET = 372;
/** Past this many agents the nodes shrink and pack tighter. */
const DENSE_AFTER = 12;

/**
 * Scene geometry. The API has no hierarchy between agents yet, so every agent is
 * a root of the design's tree layout: one row, one unit wide each, in list order.
 */
export function layoutRow(count: number, dense: boolean) {
  const step = dense ? 138 : 190;
  return { x: (i: number) => (i + 0.5) * step, y: TOP, width: Math.max(1, count) * step, height: TOP + BOTTOM };
}

interface View {
  x: number;
  y: number;
  k: number;
}

const clamp = (min: number, max: number, v: number) => Math.max(min, Math.min(max, v));

function AgentNode({ agent, dense, x, y, selected, dim, onClick }: { agent: AgentSummary; dense: boolean; x: number; y: number; selected: boolean; dim: boolean; onClick(): void }) {
  const Icon = agent.kind === 'claude-code' ? Terminal : Bot;
  const size = dense ? 60 : 80;
  const hex = [
    'ah-hex',
    dense ? 'h-15' : 'h-20',
    agent.status === 'offline' ? 'ah-hex--offline' : agent.status === 'working' ? 'ah-hex--working' : agent.kind === 'claude-code' ? 'ah-hex--signal' : '',
    selected ? 'ah-hex--selected' : '',
  ].join(' ');
  const badge = agent.status === 'working' ? 'bg-acc pulse-ring' : agent.status === 'online' ? 'bg-ok' : 'border-2 border-white/30 bg-bg';

  return (
    // A dimmed node is filtered out: still drawn in place, but out of reach and out of the accessibility tree.
    <article
      className={`absolute -translate-x-1/2 transition-opacity duration-200 ${dim ? 'opacity-25' : ''}`}
      style={{ left: x, top: y - size / 2 }}
      aria-hidden={dim || undefined}
      inert={dim}
    >
      <button
        type="button"
        className="ah-gnode"
        onClick={onClick}
        aria-pressed={selected}
        aria-label={`${agent.name}, ${STATUS_LABEL[agent.status]}${agent.paused ? ', pausado' : ''}`}
        data-status={agent.status}
      >
        <span className={`relative inline-flex ${dense ? 'h-15' : 'h-20'}`}>
          {agent.status === 'working' && <span className={`ah-hex-pulse ${dense ? 'h-15' : 'h-20'}`} />}
          <span className={hex}>
            <Icon className={`${dense ? 'size-5' : 'size-6.75'} ${selected ? 'text-white' : 'text-white/80'}`} strokeWidth={2} aria-hidden />
          </span>
          <span aria-hidden className={`absolute top-[14%] -right-px size-3.5 rounded-full ring-3 ring-bg ${badge}`} />
          {agent.paused && (
            <span aria-hidden className="absolute top-[14%] -left-0.5 inline-flex size-4.5 items-center justify-center rounded-full border border-white/20 bg-bg text-white/80">
              <Pause className="size-2.5" strokeWidth={2} aria-hidden />
            </span>
          )}
        </span>
        <span className={`flex flex-col items-center gap-0.5 ${dense ? 'max-w-29.5' : 'max-w-37.5'}`}>
          <span className={`truncate font-bold tracking-heading ${dense ? 'max-w-29.5 text-xs' : 'max-w-37.5 text-sm'} ${selected ? 'text-acc-strong' : 'text-white'}`}>
            {agent.name}
          </span>
          <span className={`meta text-2xs ${agent.status === 'working' ? 'text-acc-strong' : 'text-white/40'}`}>{agent.paused ? 'pausado' : STATUS_LABEL[agent.status]}</span>
        </span>
      </button>
      <Link
        to={`/agents/${agent.slug}`}
        aria-label={`Abrir ${agent.name}`}
        className="ah-link sr-only whitespace-nowrap focus-visible:not-sr-only focus-visible:absolute focus-visible:top-full focus-visible:left-1/2 focus-visible:mt-1 focus-visible:-translate-x-1/2"
      >
        Abrir agente
      </Link>
    </article>
  );
}

/**
 * Spatial view of a segment's agents as hex nodes, filling its container.
 * Drag the background to pan, wheel or the buttons to zoom; it fits itself to
 * the area the right-hand panel leaves free. Clicking the background deselects.
 */
export function AgentGraph({
  agents,
  shown,
  selected,
  onSelect,
  insetRight,
  children,
}: {
  agents: AgentSummary[];
  shown(agent: AgentSummary): boolean;
  selected: string | null;
  onSelect(slug: string | null): void;
  insetRight: number;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [dragging, setDragging] = useState(false);
  const dense = agents.length > DENSE_AFTER;
  const scene = layoutRow(agents.length, dense);
  const availW = Math.max(240, size.w - insetRight);

  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function fit() {
    const k = clamp(0.35, 1, Math.min((availW - 40) / scene.width, (size.h - 20) / scene.height));
    setView({ k, x: (availW - scene.width * k) / 2, y: Math.max(0, (size.h - scene.height * k) / 2) });
  }
  useLayoutEffect(fit, [agents.length, Math.round(availW), Math.round(size.h)]);

  function zoomAt(factor: number, cx: number, cy: number) {
    setView((v) => {
      const k = clamp(0.3, 2, v.k * factor);
      const r = k / v.k;
      return { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
    });
  }

  // Not a React onWheel: that listener is passive, and the page must not scroll while zooming.
  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - b.left, e.clientY - b.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  function onDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest('button, a, input, select, aside, form')) return;
    drag.current = { sx: e.clientX, sy: e.clientY, x: view.x, y: view.y, moved: false };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    setView((v) => ({ ...v, x: d.x + dx, y: d.y + dy }));
  }
  function onUp() {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (d && !d.moved) onSelect(null);
  }

  const zoomButton = 'inline-flex size-7 items-center justify-center text-white/60 hover:text-white';

  return (
    <div
      ref={box}
      className={`ah-canvas relative h-full overflow-hidden ${dragging ? 'ah-canvas--drag' : ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ width: scene.width, height: scene.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
      >
        {agents.map((a, i) => (
          <AgentNode
            key={a.id}
            agent={a}
            dense={dense}
            x={scene.x(i)}
            y={scene.y}
            selected={selected === a.slug}
            dim={!shown(a)}
            onClick={() => onSelect(selected === a.slug ? null : a.slug)}
          />
        ))}
      </div>

      <div className="meta pointer-events-none absolute bottom-3.5 left-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-2xs">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="pulse-ring size-2 rounded-full bg-acc" />
          trabalhando
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full bg-ok" />
          online
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full border-2 border-white/30" />
          offline
        </span>
      </div>

      <div className="ah-pills absolute bottom-3.5 transition-[right] duration-200" style={{ right: insetRight + 16 }}>
        <button type="button" aria-label="Diminuir zoom" className={zoomButton} onClick={() => zoomAt(1 / 1.2, availW / 2, size.h / 2)}>
          <Minus className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
        <span className="meta min-w-9.5 text-center text-2xs">{Math.round(view.k * 100)}%</span>
        <button type="button" aria-label="Aumentar zoom" className={zoomButton} onClick={() => zoomAt(1.2, availW / 2, size.h / 2)}>
          <Plus className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
        <button type="button" aria-label="Enquadrar" title="Enquadrar" className={zoomButton} onClick={fit}>
          <Maximize className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
      </div>

      {children}
    </div>
  );
}
