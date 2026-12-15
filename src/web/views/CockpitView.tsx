import { AlertTriangle, Cpu, Layers, MonitorOff, Server } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { OpsAlert, OpsEvent, OpsNode, OpsView, PortfolioApp } from '../../shared/types';
import { LoadingRows } from './WorkspaceParts';
import { useActivity } from '../components/Notifications';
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
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="eyebrow">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// --- Portfólio ---------------------------------------------------------------

/** Decorative, deterministic miniature covers, never charts of live values. */
function Cover({ id }: { id: string }) {
  const index = [...id].reduce((hash, char) => hash * 31 + char.charCodeAt(0) | 0, 0) >>> 0;
  const palette = [['#17382f', '#64e2af'], ['#352457', '#b69aff'], ['#193355', '#90ccff'], ['#442534', '#f4a4c6']];
  const [base, ink] = palette[index % palette.length];
  return (
    <svg className="nw-cover" viewBox="0 0 90 58" aria-hidden fill="none" stroke={ink} strokeWidth="2">
      <rect width="90" height="58" fill={base} stroke="none" />
      {index % 2 ? (
        <>
          <path d="M16 34 40 14 55 41 72 18 40 14M16 34 55 41" opacity=".55" />
          {[[16,34],[40,14],[55,41],[72,18]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="4" fill={ink} />)}
        </>
      ) : (
        <>
          <path d="M9 18H81M9 30H81M9 42H81" opacity=".2" />
          <path d="M9 44 29 23 47 34 65 13 81 29" />
          <circle cx="65" cy="13" r="3.5" fill={ink} />
        </>
      )}
    </svg>
  );
}

function AppLine({ app, now }: { app: PortfolioApp; now: number }) {
  const age = commitAgeDays(app.lastCommit, now);
  const pendingTests = app.testsTotal - app.testsTested;
  const resume = app.tier === 'gaveta' || app.tier === 'quarentena';
  const tone = /parado|falha|bloquead/i.test(app.status) ? 'red'
    : /espera|pausad|pendente/i.test(app.status) ? 'amber'
    : /ativ[oa]|testes|concluíd/i.test(app.status) ? 'green' : 'purple';
  return (
    <li className="nw-card nw-project">
      <Cover id={app.id} />
      <div className="nw-project-body">
        <h3 className="font-bold">{app.name}</h3>
        {app.nextTask && <p className="text-sm">Próximo: {app.nextTask}</p>}
        {resume && <p className="text-sm">{app.resume ?? 'Sem resume — anote como retomar.'}</p>}
        <div className="nw-note flex flex-wrap gap-x-2">
          <span>
            {app.openTasks} {app.openTasks === 1 ? 'tarefa aberta' : 'tarefas abertas'}
            {pendingTests > 0 && ` · ${pendingTests} ${pendingTests === 1 ? 'teste pendente' : 'testes pendentes'}`}
          </span>
          {age != null && (
            <span className={age > STALE_COMMIT_DAYS ? 'nw-warning' : ''} title={`Último commit em ${app.lastCommit}`}>
              {age > STALE_COMMIT_DAYS && <AlertTriangle aria-label="Parado" className="mr-1 inline size-3.5" strokeWidth={2} />}
              commit há {age} {age === 1 ? 'dia' : 'dias'}
            </span>
          )}
        </div>
      </div>
      {app.status && <span className="nw-tag" data-tone={tone}>{app.status}</span>}
    </li>
  );
}

const tiers = { foco: 'Foco', manutencao: 'Manutenção', gaveta: 'Gaveta', quarentena: 'Quarentena' } as const;
type TierKey = keyof typeof tiers;

export function PortfolioBoard({ apps, reportedAt, now }: { apps: PortfolioApp[]; reportedAt: number | null; now: number }) {
  const [section, setSection] = useState<TierKey>('foco');
  const visible = apps.filter((a) => a.tier === section).sort((a, b) => a.name.localeCompare(b.name));
  const fronts = [...new Set(visible.map((a) => a.front ?? a.id))].sort();
  return (
    <>
      <div role="group" aria-label="Seção do portfólio" className="nw-switches">
        {(Object.keys(tiers) as TierKey[]).map((tier) => (
          <button key={tier} type="button" className="nw-control" aria-pressed={tier === section}
            onClick={() => setSection(tier)}>{tiers[tier]}</button>
        ))}
      </div>
      <section aria-label={tiers[section]} className="grid gap-2.5">
        <div className="nw-note flex flex-wrap justify-between gap-1">
          {section === 'foco' ? (
            <span className={fronts.length > MAX_FRONTS ? 'text-err' : ''} aria-label="Frentes em foco">Foco {fronts.length}/{MAX_FRONTS}</span>
          ) : <span>{visible.length} {visible.length === 1 ? 'app' : 'apps'}</span>}
          {reportedAt != null && <span>Sincronizado {formatAgo(reportedAt, now)}</span>}
        </div>
        {!visible.length ? <p role="status" className="nw-note">Nenhum app em {tiers[section].toLocaleLowerCase('pt-BR')}.</p>
          : section === 'foco' ? fronts.map((front) => {
            const group = visible.filter((a) => (a.front ?? a.id) === front);
            return (
              <article key={front} aria-label={`Frente ${front}`}>
                {group.length > 1 && <h2 className="nw-note mb-2">Frente {front}</h2>}
                <ul className="grid gap-2">{group.map((a) => <AppLine key={a.id} app={a} now={now} />)}</ul>
              </article>
            );
          }) : (
            <ul className="grid gap-2" aria-label={tiers[section]}>
              {visible.map((a) => <AppLine key={a.id} app={a} now={now} />)}
            </ul>
          )}
      </section>
    </>
  );
}

function RecentActivity() {
  const activity = useActivity();
  if (!activity) return null;
  return (
    <Section title="Atividade recente">
      {!activity.notices.length ? <p className="nw-note">Nenhuma atualização nesta sessão.</p> :
        <ol className="grid gap-1.5">
          {activity.notices.slice(0, 4).map((notice) => (
            <li key={notice.id} className="nw-card flex flex-wrap items-center gap-2 p-3">
              <span aria-hidden className="size-2 shrink-0 rounded-full bg-ok" />
              <span className="min-w-0 flex-[1_1_12rem]">{notice.subject} · {notice.title}</span>
              <Link className="nw-link" to={notice.href} onClick={() => activity.markRead(notice.id)}>
                {notice.kind === 'task' ? 'Abrir tarefa' : 'Abrir chat'}
              </Link>
            </li>
          ))}
        </ol>}
    </Section>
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
      <div className="flex flex-col gap-1 py-1.5" style={{ paddingLeft: `min(${depth * 12}px, 15%)` }}>
        <p className="flex flex-wrap items-center gap-2">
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
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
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
    <div className="flex flex-col gap-5">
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
              <li key={a.slug} className="min-w-0">
                <Link to={`/agents/${a.slug}`} className="glass inline-flex max-w-full flex-wrap items-center gap-2 px-3 py-1.5 text-sm hover:border-white/25">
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
    <div className="nw-page">
      <header className="nw-heading">
        <div>
          <h1>{tab === 'portfolio' ? 'Portfólio' : 'Em execução'}</h1>
          {tab === 'portfolio' && <p className="nw-note">Veja o que está em foco e o que exige atenção.</p>}
        </div>
        <nav aria-label="Abas do cockpit" className="nw-switches">
          <Link to="/" aria-current={tab === 'portfolio' ? 'page' : undefined} className={tabClass(tab === 'portfolio')}>
            Portfólio
          </Link>
          <Link to="/execucao" aria-current={tab === 'execucao' ? 'page' : undefined} className={tabClass(tab === 'execucao')}>
            Em execução{alertCount > 0 && <span className="ml-1.5 rounded-full bg-err px-1.5 text-xs text-black">{alertCount}</span>}
          </Link>
        </nav>
      </header>
      {tab === 'portfolio' ? (
        portfolio.error && !portfolio.data ? (
          <p className="glass px-4 py-3 text-err">{portfolio.error}</p>
        ) : portfolio.data && portfolio.data.apps.length > 0 ? (
          <>
            {portfolio.error && <p role="alert" className="text-err">{portfolio.error}</p>}
            <PortfolioBoard apps={portfolio.data.apps} reportedAt={portfolio.data.reportedAt} now={now} />
          </>
        ) : (
          portfolio.loading ? <LoadingRows label="Carregando portfólio" /> : <p className="meta">Nada sincronizado ainda. Rode `node scripts/cockpit-sync.mjs --once`.</p>
        )
      ) : (
        <>
          {ops.error && <p role="alert" className="text-err">{ops.error}</p>}
          {ops.loading ? <LoadingRows label="Carregando execução" /> : <RunningNow ops={ops.data} now={now} />}
        </>
      )}
      {tab === 'portfolio' && <RecentActivity />}
    </div>
  );
}
