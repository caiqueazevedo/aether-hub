import { AlertTriangle, Cpu, Layers, MonitorOff, Server } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { OpsAlert, OpsEvent, OpsNode, OpsView, PortfolioApp } from '../../shared/types';
import { ServicesPanel } from '../components/ServicesPanel';
import { useAgents } from '../hooks/agents';
import { useCockpitOps, useCockpitPortfolio } from '../hooks/cockpit';
import { useServices } from '../hooks/services';
import { formatAgo, formatDuration, formatShortTime } from '../lib/format';

export const MAX_FRONTS = 3;
/** A Foco app without a commit for longer than this is drifting. */
export const STALE_COMMIT_DAYS = 7;
/** The sync sends the night panel every 15 s; past this the panel (or the sync) is down. */
export const PANEL_OFF_MS = 90_000;

const DAY_MS = 86_400_000;

export function commitAgeDays(lastCommit: string | null, now: number): number | null {
  if (!lastCommit) return null;
  return Math.max(0, Math.floor((now - Date.parse(`${lastCommit}T12:00:00-03:00`)) / DAY_MS));
}

function useClock(fixed?: number, everyMs = 15_000): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed != null) return;
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [fixed, everyMs]);
  return fixed ?? now;
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="eyebrow">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// --- Portfólio ---------------------------------------------------------------

function AppLine({ app, now }: { app: PortfolioApp; now: number }) {
  const age = commitAgeDays(app.lastCommit, now);
  const pendingTests = app.testsTotal - app.testsTested;
  return (
    <li className="flex flex-col gap-1 border-t border-white/10 pt-2 first:border-0 first:pt-0">
      <p className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">{app.name}</span>
        {age != null && (
          <span
            className={`meta whitespace-nowrap ${age > STALE_COMMIT_DAYS ? 'text-err' : ''}`}
            title={`Último commit em ${app.lastCommit}`}
          >
            {age > STALE_COMMIT_DAYS && <AlertTriangle aria-label="Parado" className="mr-1 inline size-3.5" strokeWidth={2} />}
            commit há {age} {age === 1 ? 'dia' : 'dias'}
          </span>
        )}
      </p>
      <p className="meta">
        {app.openTasks} {app.openTasks === 1 ? 'tarefa aberta' : 'tarefas abertas'}
        {pendingTests > 0 && ` · ${pendingTests} ${pendingTests === 1 ? 'teste pendente' : 'testes pendentes'}`}
      </p>
      {app.nextTask && <p className="text-sm text-white/70">Próximo: {app.nextTask}</p>}
    </li>
  );
}

function TierList({ title, apps, withResume = false }: { title: string; apps: PortfolioApp[]; withResume?: boolean }) {
  return (
    <Section title={`${title} (${apps.length})`}>
      {apps.length === 0 ? (
        <p className="meta">Nenhum app.</p>
      ) : (
        <ul className="glass flex flex-col gap-2 p-4" aria-label={title}>
          {apps.map((a) => (
            <li key={a.id} className="flex flex-col gap-0.5">
              <p className="flex items-baseline justify-between gap-2">
                <span className="font-semibold">{a.name}</span>
                <span className="meta">{a.openTasks} abertas</span>
              </p>
              {withResume && <p className="text-sm text-white/70">{a.resume ?? <span className="meta">Sem resume — anote como retomar.</span>}</p>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function PortfolioBoard({ apps, reportedAt, now }: { apps: PortfolioApp[]; reportedAt: number | null; now: number }) {
  const foco = apps.filter((a) => a.tier === 'foco');
  const fronts = [...new Set(foco.map((a) => a.front ?? a.id))].sort();
  const of = (tier: PortfolioApp['tier']) => apps.filter((a) => a.tier === tier).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="flex flex-col gap-8">
      <Section
        title="Foco"
        aside={
          <span className={`meta ${fronts.length > MAX_FRONTS ? 'text-err' : ''}`} aria-label="Frentes em foco">
            Foco {fronts.length}/{MAX_FRONTS}
            {reportedAt != null && ` · sincronizado ${formatAgo(reportedAt, now)}`}
          </span>
        }
      >
        {fronts.length === 0 ? (
          <p className="meta">Nenhuma frente em foco.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-3">
            {fronts.map((front) => (
              <article key={front} aria-label={`Frente ${front}`} className="glass flex flex-col gap-3 p-5">
                <h3 className="text-lg font-bold tracking-[-0.015em] capitalize">{front}</h3>
                <ul className="flex flex-col gap-2">
                  {foco
                    .filter((a) => (a.front ?? a.id) === front)
                    .map((a) => (
                      <AppLine key={a.id} app={a} now={now} />
                    ))}
                </ul>
              </article>
            ))}
          </div>
        )}
      </Section>
      <div className="grid gap-6 md:grid-cols-3">
        <TierList title="Manutenção" apps={of('manutencao')} />
        <TierList title="Gaveta" apps={of('gaveta')} withResume />
        <TierList title="Quarentena" apps={of('quarentena')} withResume />
      </div>
    </div>
  );
}

// --- Em execução -------------------------------------------------------------

const STATUS_TONE: Record<string, string> = {
  rodando: 'bg-acc',
  concluído: 'bg-ok',
  falhou: 'bg-err',
  aguardando: 'border-2 border-white/30',
};

function NodeRow({ node, byParent, depth }: { node: OpsNode; byParent: Map<string, OpsNode[]>; depth: number }) {
  const children = byParent.get(node.id) ?? [];
  return (
    <li>
      <div className="flex flex-col gap-1 py-1.5" style={{ paddingLeft: depth * 16 }}>
        <p className="flex items-center gap-2">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${STATUS_TONE[node.status] ?? 'bg-white/30'}`} />
          <span className="font-semibold">{node.name}</span>
          <span className="meta">{node.status}</span>
          {node.progress != null && <span className="meta ml-auto">{node.progress}%</span>}
          {node.eta_s != null && <span className="meta">ETA {formatDuration(node.eta_s * 1000)}</span>}
        </p>
        {node.progress != null && (
          <div className="h-1 rounded-full bg-white/10" role="progressbar" aria-valuenow={node.progress} aria-valuemin={0} aria-valuemax={100} aria-label={node.name}>
            <div className={`h-1 rounded-full ${node.status === 'falhou' ? 'bg-err' : 'bg-acc'}`} style={{ width: `${Math.min(100, node.progress)}%` }} />
          </div>
        )}
        {node.activity && <p className="text-sm break-words text-white/60">{node.activity}</p>}
        {node.note && <p className="meta break-words">{node.note}</p>}
      </div>
      {children.length > 0 && (
        <ul>
          {children.map((c) => (
            <NodeRow key={c.id} node={c} byParent={byParent} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function NightTree({ tree }: { tree: OpsView['tree'] }) {
  if (!tree) return <p className="meta">O painel não mandou a árvore.</p>;
  const byParent = new Map<string, OpsNode[]>();
  for (const n of tree.nodes) {
    if (n.parent == null) continue;
    byParent.set(n.parent, [...(byParent.get(n.parent) ?? []), n]);
  }
  const roots = tree.nodes.filter((n) => n.id === tree.root || n.parent == null || !tree.nodes.some((p) => p.id === n.parent));
  return (
    <ul className="glass p-4" aria-label="Árvore da madrugada">
      {roots.map((n) => (
        <NodeRow key={n.id} node={n} byParent={byParent} depth={0} />
      ))}
    </ul>
  );
}

interface GpuSection {
  ok?: boolean;
  error?: string;
  gpus?: { mem_used_mb: number; mem_total_mb: number; util_pct: number }[];
}
interface PodService {
  name: string;
  up: boolean;
  error?: string;
}
interface ComfyInstance {
  name: string;
  up: boolean;
  running?: number;
  pending?: number;
  error?: string;
}
interface QaProcess {
  pid: number;
  module: string;
  run: string | null;
  elapsed_s: number | null;
}

function Card({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <article aria-label={title} className="glass flex flex-col gap-2 p-4">
      <h3 className="flex items-center gap-2 font-semibold">
        {icon} {title}
      </h3>
      {children}
    </article>
  );
}

const asList = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function OpsCards({ sections }: { sections: OpsView['sections'] }) {
  const gpu = (sections.gpu?.value ?? null) as GpuSection | null;
  const pod = asList<PodService>(sections.services?.value);
  const comfy = asList<ComfyInstance>(sections.comfy?.value);
  const procs = asList<QaProcess>(sections.processes?.value);
  const icon = 'size-4 text-white/60';
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card title="Pod / GPU" icon={<Cpu className={icon} aria-hidden />}>
        {gpu?.ok && gpu.gpus?.length ? (
          gpu.gpus.map((g, i) => (
            <p key={i} className="meta">
              GPU {i}: {g.util_pct}% · {Math.round(g.mem_used_mb / 1024)}/{Math.round(g.mem_total_mb / 1024)} GB
            </p>
          ))
        ) : (
          <p className="meta">GPU sem leitura{gpu?.error ? `: ${gpu.error}` : ''}</p>
        )}
        {pod.map((s) => (
          <p key={s.name} className="meta flex items-center gap-2">
            <span aria-hidden className={`size-2 rounded-full ${s.up ? 'bg-ok' : 'bg-err'}`} /> {s.name}: {s.up ? 'no ar' : 'offline'}
          </p>
        ))}
      </Card>
      <Card title="ComfyUI" icon={<Layers className={icon} aria-hidden />}>
        {comfy.length === 0 && <p className="meta">Sem instâncias.</p>}
        {comfy.map((c) => (
          <p key={c.name} className="meta flex items-center gap-2">
            <span aria-hidden className={`size-2 rounded-full ${c.up ? 'bg-ok' : 'bg-err'}`} /> {c.name}:{' '}
            {c.up ? `${c.running ?? 0} rodando · ${c.pending ?? 0} na fila` : 'offline'}
          </p>
        ))}
      </Card>
      <Card title="Processos" icon={<Server className={icon} aria-hidden />}>
        {procs.length === 0 && <p className="meta">Nenhum processo de QA.</p>}
        {procs.map((p) => (
          <p key={p.pid} className="meta break-words">
            {p.module}
            {p.run ? ` · ${p.run}` : ''}
            {p.elapsed_s != null ? ` · ${formatDuration(p.elapsed_s * 1000)}` : ''}
          </p>
        ))}
      </Card>
    </div>
  );
}

function Alerts({ alerts }: { alerts: OpsAlert[] }) {
  if (alerts.length === 0) return null;
  return (
    <ul aria-label="Alertas" className="flex flex-col gap-2">
      {alerts.map((a) => (
        <li
          key={`${a.kind}:${a.nodeId ?? ''}`}
          role="alert"
          className={`glass flex items-center gap-2 px-4 py-3 ${a.level === 'error' ? 'border-err-40 text-err' : 'text-white/90'}`}
        >
          <AlertTriangle className="size-4 shrink-0" strokeWidth={2} aria-hidden /> {a.message}
        </li>
      ))}
    </ul>
  );
}

function NightTimeline({ events }: { events: OpsEvent[] }) {
  if (events.length === 0) return <p className="meta">Nada mudou ainda.</p>;
  return (
    <ol className="glass flex flex-col gap-1.5 p-4" aria-label="Linha do tempo">
      {events.map((e) => (
        <li key={e.id} className="flex gap-3 text-sm">
          <span className="meta w-12 shrink-0">{formatShortTime(e.at)}</span>
          <span className={e.level === 'error' ? 'text-err' : e.level === 'warn' ? 'text-white' : 'text-white/80'}>{e.message}</span>
        </li>
      ))}
    </ol>
  );
}

export function RunningNow({ ops, now }: { ops: OpsView | null; now: number }) {
  const services = useServices();
  const agents = useAgents();
  const working = agents.data.filter((a) => a.status === 'working');
  const panelOff = !ops?.reportedAt || now - ops.reportedAt > PANEL_OFF_MS;
  // The stale alert says the same as the banner below; show it once.
  const alerts = (ops?.alerts ?? []).filter((a) => a.kind !== 'stale');

  return (
    <div className="flex flex-col gap-8">
      <Alerts alerts={alerts} />
      {panelOff && (
        <p role="status" className="glass flex items-center gap-2 px-4 py-3 text-white/80">
          <MonitorOff className="size-4 shrink-0" strokeWidth={2} aria-hidden />
          Painel da madrugada desligado
          {ops?.reportedAt ? ` — último snapshot ${formatAgo(ops.reportedAt, now)} (${formatShortTime(ops.reportedAt)})` : ' — nenhum snapshot ainda'}
        </p>
      )}
      <Section title="Agentes trabalhando">
        {working.length === 0 ? (
          <p className="meta">Ninguém trabalhando agora.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {working.map((a) => (
              <li key={a.slug}>
                <Link to={`/agents/${a.slug}`} className="glass inline-flex items-center gap-2 px-3 py-1.5 text-sm hover:border-white/25">
                  <span aria-hidden className="size-2 rounded-full bg-acc pulse-ring" /> {a.name}
                  {a.lastEvent && <span className="meta">· {a.lastEvent.message}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Serviços">
        {services.data.length === 0 ? <p className="meta">Nenhum serviço reportado.</p> : <ServicesPanel services={services.data} onChange={services.replace} />}
      </Section>
      {ops?.tree !== undefined && ops?.reportedAt != null && (
        <>
          <Section title="Madrugada">
            <NightTree tree={ops.tree} />
          </Section>
          <OpsCards sections={ops.sections} />
        </>
      )}
      <Section title="Linha do tempo">
        <NightTimeline events={ops?.events ?? []} />
      </Section>
    </div>
  );
}

// --- View --------------------------------------------------------------------

export type CockpitTab = 'portfolio' | 'execucao';

export function CockpitView({ tab = 'portfolio', now: fixedNow }: { tab?: CockpitTab; now?: number }) {
  const now = useClock(fixedNow);
  const portfolio = useCockpitPortfolio();
  const ops = useCockpitOps('madrugada');
  const alertCount = (ops.data?.alerts ?? []).filter((a) => a.kind !== 'stale').length;
  const tabClass = (on: boolean) =>
    `rounded-[9px] px-3 py-1.5 text-sm ${on ? 'bg-white/10 text-white' : 'text-white/60 hover:bg-white/5 hover:text-white'}`;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-light tracking-[-0.03em]">Cockpit</h1>
        <nav aria-label="Abas do cockpit" className="flex gap-1">
          <Link to="/" aria-current={tab === 'portfolio' ? 'page' : undefined} className={tabClass(tab === 'portfolio')}>
            Portfólio
          </Link>
          <Link to="/execucao" aria-current={tab === 'execucao' ? 'page' : undefined} className={tabClass(tab === 'execucao')}>
            Em execução{alertCount > 0 && <span className="ml-1.5 rounded-full bg-err px-1.5 text-xs text-black">{alertCount}</span>}
          </Link>
        </nav>
      </header>
      {tab === 'portfolio' ? (
        portfolio.error ? (
          <p className="glass px-4 py-3 text-err">{portfolio.error}</p>
        ) : portfolio.data && portfolio.data.apps.length > 0 ? (
          <PortfolioBoard apps={portfolio.data.apps} reportedAt={portfolio.data.reportedAt} now={now} />
        ) : (
          !portfolio.loading && <p className="meta">Nada sincronizado ainda. Rode `node scripts/cockpit-sync.mjs --once`.</p>
        )
      ) : (
        <RunningNow ops={ops.data} now={now} />
      )}
    </div>
  );
}
