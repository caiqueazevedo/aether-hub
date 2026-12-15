import { Maximize, Minus, Plus } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { AgentStatus, AgentSummary } from '../../../shared/types';
import { useReducedMotion } from '../../hooks/reduced-motion';
import { fitView, layoutGraph, linkKey, linkPath, zoomAt, type GraphLink, type Point, type View } from '../../lib/graph';
import { AgentNode } from './AgentNode';

export type StatusFilter = 'all' | AgentStatus;

const WAVE_DUR = '1.8s';

/** The energy wave running sender → receiver: a gradient whose stops slide along the link. */
function Wave({ id, a, b, d }: { id: string; a: Point; b: Point; d: string }) {
  const stops: [number, string, number][] = [
    [-0.45, 'var(--acc)', 0],
    [-0.15, 'var(--acc)', 0.85],
    [0, 'var(--signal-cyan)', 1],
    [0.02, 'var(--signal-cyan)', 0],
  ];
  return (
    <g>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={a.x} y1={a.y} x2={b.x} y2={b.y}>
          {stops.map(([offset, color, opacity], i) => (
            <stop key={i} offset="0" stopColor={color} stopOpacity={opacity}>
              <animate attributeName="offset" values={`${offset};${offset + 1.5}`} dur={WAVE_DUR} repeatCount="indefinite" />
            </stop>
          ))}
        </linearGradient>
      </defs>
      <path d={d} fill="none" stroke={`url(#${id})`} strokeWidth={6} strokeLinecap="round" opacity={0.35} style={{ filter: 'blur(4px)' }} />
      <path d={d} fill="none" stroke={`url(#${id})`} strokeWidth={2.5} strokeLinecap="round" />
      <circle r={3.5} fill="#fff" style={{ filter: 'drop-shadow(0 0 6px var(--signal-cyan))' }}>
        <animateMotion dur={WAVE_DUR} repeatCount="indefinite" path={d} keyPoints="0;1;1" keyTimes="0;0.66;1" calcMode="linear" />
      </circle>
    </g>
  );
}

function Legend({ peers }: { peers: boolean }) {
  return (
    <div className="meta pointer-events-none absolute bottom-3.5 left-4 hidden max-w-[60%] sm:flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
      <span className="inline-flex items-center gap-1.5">
        <span className="pulse-ring size-2 rounded-full bg-acc" />
        trabalhando
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2 rounded-full bg-ok" />
        online
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2 rounded-full border-2 border-white/30" />
        offline
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-0.5 w-[22px] rounded-sm bg-[linear-gradient(90deg,transparent,var(--acc),var(--signal-cyan))]" />
        comunicando
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="w-[22px] border-t border-white/25" />
        hierarquia
      </span>
      {peers && (
        <span className="inline-flex items-center gap-1.5">
          <span className="w-[22px] border-t border-dashed border-white/25" />
          par
        </span>
      )}
    </div>
  );
}

const pill = 'flex items-center gap-0.5 rounded-full border border-white/10 bg-[rgb(7_8_15/0.55)] p-0.5 backdrop-blur-md';
const zoomButton = 'inline-flex size-7 items-center justify-center rounded-full text-white/60 hover:text-white';

interface Props {
  agents: AgentSummary[];
  links: GraphLink[];
  selected: string | null;
  onSelect(slug: string | null): void;
  filter: StatusFilter;
  /** Width covered by a floating panel on the right; fitting and the zoom control keep clear of it. */
  insetRight?: number;
  children?: ReactNode;
}

/**
 * A segment's agents in space: hierarchy top-down, links as curves, a wave on
 * the ones that are talking. The canvas pans (drag), zooms (wheel, buttons)
 * and fits itself to the visible area. The filter dims nodes, never hides them.
 *
 * It fills its nearest positioned parent (absolute, inset 0), which must give it
 * a real size: a parent sized only by min-height leaves `height: 100%` at zero,
 * and the overflow clip then hides the whole graph.
 */
export function AgentGraph({ agents, links, selected, onSelect, filter, insetRight = 0, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const uid = useId().replace(/:/g, '');
  const reduce = useReducedMotion();
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null);
  const layout = useMemo(() => layoutGraph(agents), [agents]);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const availW = Math.max(240, size.w - insetRight);
  const fit = () => setView(fitView(layout, availW, size.h));
  // Refit when the team, the canvas or the panel changes — not on every status push.
  const fitKey = `${agents.map((a) => `${a.slug}<${a.parentSlug ?? ''}`).join(',')}|${Math.round(availW)}|${Math.round(size.h)}`;
  useLayoutEffect(fit, [fitKey]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      setView((v) => zoomAt(v, e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - b.left, e.clientY - b.top));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('button, a, input, select, textarea, aside, form')) return;
    // Also stops the browser from starting a text selection where the drag began.
    e.preventDefault();
    drag.current = { sx: e.clientX, sy: e.clientY, x: view.x, y: view.y, moved: false };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    setView((v) => ({ ...v, x: d.x + dx, y: d.y + dy }));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    // A click on the empty canvas, not a drag, clears the selection.
    if (d && !d.moved) onSelect(null);
  };

  const { pos, node } = layout;
  // Between rows a link runs from the bottom of the upper hex to the top of the lower one.
  const ends = (l: GraphLink): [Point, Point] => {
    const a = pos[l.from];
    const b = pos[l.to];
    if (Math.abs(a.y - b.y) < 1) return [a, b];
    const below = node / 2;
    const [top, bottom] = a.y < b.y ? [a, b] : [b, a];
    const from = { x: top.x, y: top.y + below };
    const to = { x: bottom.x, y: bottom.y - node / 2 };
    return a.y < b.y ? [from, to] : [to, from];
  };
  const shown = (a: AgentSummary | undefined) => !a || filter === 'all' || a.status === filter;
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  const talking = new Set(links.filter((l) => l.active).flatMap((l) => [l.from, l.to]));
  const edges = links.filter((l) => pos[l.from] && pos[l.to]);

  return (
    <div
      ref={box}
      className="graph-canvas absolute inset-0 overflow-hidden bg-[radial-gradient(50rem_30rem_at_45%_20%,var(--acc-faint),transparent_70%)]"
      data-dragging={dragging || undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ width: layout.width, height: layout.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
      >
        <svg width={layout.width} height={layout.height} className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden>
          {edges.map((l, i) => {
            const [a, b] = ends(l);
            const d = linkPath(a, b);
            const dim = !(shown(bySlug.get(l.from)) && shown(bySlug.get(l.to)));
            const hot = selected !== null && (l.from === selected || l.to === selected);
            const faded = selected !== null && !hot && !l.active;
            return (
              <g key={linkKey(l)} opacity={dim ? 0.2 : faded ? 0.45 : 1} data-link={linkKey(l)} data-active={l.active || undefined}>
                <path
                  d={d}
                  fill="none"
                  stroke={l.active ? 'var(--acc-40)' : hot ? 'rgb(255 255 255 / 0.4)' : 'rgb(255 255 255 / 0.1)'}
                  strokeWidth={hot ? 1.5 : 1}
                  strokeDasharray={l.kind === 'peer' ? '4 5' : undefined}
                />
                {l.active && !reduce && <Wave id={`${uid}w${i}`} a={a} b={b} d={d} />}
                {l.active && reduce && <path d={d} fill="none" stroke="var(--signal-cyan)" strokeWidth={2} />}
              </g>
            );
          })}
        </svg>
        {agents.map(
          (a) =>
            pos[a.slug] && (
              <AgentNode
                key={a.slug}
                agent={a}
                x={pos[a.slug].x}
                y={pos[a.slug].y}
                size={node}
                talking={talking.has(a.slug)}
                selected={selected === a.slug}
                dim={!shown(a)}
                onClick={() => onSelect(selected === a.slug ? null : a.slug)}
              />
            ),
        )}
      </div>

      <Legend peers={links.some((l) => l.kind === 'peer')} />

      <div className={`${pill} absolute bottom-3.5 transition-[right] duration-200`} style={{ right: insetRight + 16 }}>
        <button type="button" aria-label="Diminuir zoom" className={zoomButton} onClick={() => setView((v) => zoomAt(v, 1 / 1.2, availW / 2, size.h / 2))}>
          <Minus className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
        <span className="meta min-w-[38px] text-center text-[11px]">{Math.round(view.k * 100)}%</span>
        <button type="button" aria-label="Aumentar zoom" className={zoomButton} onClick={() => setView((v) => zoomAt(v, 1.2, availW / 2, size.h / 2))}>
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

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'working', label: 'Trabalhando' },
  { value: 'online', label: 'Online' },
  { value: 'offline', label: 'Offline' },
];

/** The quiet mono pill row overlaid on the canvas. */
export function GraphFilter({ value, onChange }: { value: StatusFilter; onChange(v: StatusFilter): void }) {
  return (
    <div className={pill} role="group" aria-label="Filtrar por status">
      {FILTERS.map((f) => (
        <button
          key={f.value}
          type="button"
          aria-pressed={value === f.value}
          onClick={() => onChange(f.value)}
          className={`rounded-full px-2.5 py-[3px] font-mono text-[11px] leading-4 ${value === f.value ? 'bg-white/10 text-white' : 'text-white/40 hover:text-white/80'}`}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}
