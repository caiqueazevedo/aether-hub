import { FileUp, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ADSENSE_PHASES, AUDIT_CATEGORIES, RESPONSIVE_PRESETS, type AdsensePhase, type AuditCategoryId, type AuditOptions, type AuditRun, type AuditSite, type ResponsivePreset } from '../../shared/types';
import { EmptyState } from '../components/EmptyState';
import { useAudits } from '../hooks/audits';
import { api } from '../lib/api';
import { adsenseOptions, ADSENSE_PHASE_LABEL, isOpen, isRunnerOnline, parseReportFile, RUN_STATUS, runnerCommand, scoreTone, shownScore, siteAddress, sortSites, TONE_TEXT } from '../lib/audits';
import { hubOrigin } from '../lib/chat';
import { formatAgo } from '../lib/format';
import { LoadingRows, Sheet } from './WorkspaceParts';
import './audits.css';

const RESPONSIVE_LABEL: Record<ResponsivePreset, string> = { full: 'Completa (todos os aparelhos e zooms)', quick: 'Rápida', off: 'Desligada' };

export function ScoreBadge({ score, grade, big = false }: { score: number | null | undefined; grade?: string | null; big?: boolean }) {
  return (
    <span className={`au-score ${big ? 'au-score--big' : ''} ${TONE_TEXT[scoreTone(score)]}`} aria-label={score === null || score === undefined ? 'Sem nota' : `Nota ${Math.round(score)}${grade ? `, conceito ${grade}` : ''}`}>
      <strong>{shownScore(score)}</strong>
      <span>{grade || '–'}</span>
    </span>
  );
}

export function RunLog({ run }: { run: AuditRun }) {
  if (!run.logTail.length) return <p className="nw-note">{run.status === 'queued' ? 'Esperando o executor no PC pegar a auditoria.' : 'Sem saída ainda.'}</p>;
  return <pre className="au-log" aria-label="Saída do auditor">{run.logTail.join('\n')}</pre>;
}

type SiteInput = { name: string; url: string; startCommand: string | null; cwd: string | null; options: AuditOptions };

function SiteForm({ site, onSaved, onCancel }: { site?: AuditSite; onSaved(site: AuditSite): void; onCancel(): void }) {
  const [name, setName] = useState(site?.name ?? '');
  const [url, setUrl] = useState(site?.url ?? '');
  const [autoHttps, setAutoHttps] = useState(true);
  const [startCommand, setStartCommand] = useState(site?.startCommand ?? '');
  const [cwd, setCwd] = useState(site?.cwd ?? '');
  const [maxPages, setMaxPages] = useState(String(site?.options.maxPages ?? 10));
  const [responsive, setResponsive] = useState<ResponsivePreset>(site?.options.responsive ?? 'full');
  const [categories, setCategories] = useState<AuditCategoryId[]>(site?.options.categories ?? []);
  const [lighthouse, setLighthouse] = useState(site?.options.lighthouse ?? true);
  const [ai, setAi] = useState(site?.options.ai ?? true);
  const [externalLinks, setExternalLinks] = useState(site?.options.externalLinks ?? true);
  const [adsense, setAdsense] = useState(!!site?.options.adsense);
  const [phase, setPhase] = useState<AdsensePhase>(site?.options.adsense?.phase ?? 1);
  const [publisherId, setPublisherId] = useState(site?.options.adsense?.publisherId ?? '');
  const [searchConsole, setSearchConsole] = useState(site?.options.adsense?.searchConsole ?? '');
  const [review, setReview] = useState(site?.options.adsense?.review ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(id: AuditCategoryId) {
    setCategories((list) => (list.includes(id) ? list.filter((c) => c !== id) : [...list, id]));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const address = siteAddress(url, autoHttps);
    if ('error' in address) return setError(address.error);
    const pages = Number(maxPages);
    if (!Number.isInteger(pages) || pages < 1 || pages > 200) return setError('Páginas: um número de 1 a 200.');
    const ads = adsense ? adsenseOptions({ phase, publisherId, searchConsole, review }) : null;
    if (ads && 'error' in ads) return setError(ads.error);
    const input: SiteInput = {
      name: name.trim() || url.trim(),
      url: address.url,
      startCommand: startCommand.trim() || null,
      cwd: cwd.trim() || null,
      options: { maxPages: pages, responsive, lighthouse, ai, externalLinks, ...(categories.length ? { categories } : {}), ...(ads ? { adsense: ads.options } : {}) },
    };
    setBusy(true);
    setError(null);
    try {
      onSaved(site ? await api.updateAuditSite(site.slug, input) : await api.createAuditSite(input));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="au-form" onSubmit={submit} aria-label={site ? `Editar ${site.name}` : 'Novo site'}>
      <label>
        <span className="nw-note">Endereço</span>
        <input
          required
          type={autoHttps ? 'text' : 'url'}
          inputMode="url"
          autoCapitalize="off"
          spellCheck={false}
          className="nw-field"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="http://localhost:3000"
        />
      </label>
      <label className="au-inline">
        <input type="checkbox" checked={autoHttps} onChange={(e) => setAutoHttps(e.target.checked)} /> Colocar https:// sozinho quando faltar (localhost fica com http://)
      </label>
      <label>
        <span className="nw-note">Nome</span>
        <input className="nw-field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Meu site" />
      </label>
      <fieldset>
        <legend className="nw-note">Se o site estiver fora do ar (opcional)</legend>
        <label>
          <span className="nw-note">Comando para subir</span>
          <input className="nw-field font-mono text-sm" value={startCommand} onChange={(e) => setStartCommand(e.target.value)} placeholder="npm run dev" />
        </label>
        <label>
          <span className="nw-note">Pasta do projeto no PC</span>
          <input className="nw-field font-mono text-sm" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="G:\meu-site" />
        </label>
        <p className="nw-note">O executor só roda esse comando se for iniciado com --allow-start.</p>
      </fieldset>
      <label>
        <span className="nw-note">Máximo de páginas</span>
        <input className="nw-field" inputMode="numeric" value={maxPages} onChange={(e) => setMaxPages(e.target.value)} />
      </label>
      <label>
        <span className="nw-note">Responsividade</span>
        <select className="nw-field" value={responsive} onChange={(e) => setResponsive(e.target.value as ResponsivePreset)}>
          {RESPONSIVE_PRESETS.map((p) => <option key={p} value={p}>{RESPONSIVE_LABEL[p]}</option>)}
        </select>
      </label>
      <fieldset>
        <legend className="nw-note">Categorias (nenhuma marcada = todas)</legend>
        <div className="au-checks">
          {AUDIT_CATEGORIES.map((c) => (
            <label key={c.id}><input type="checkbox" checked={categories.includes(c.id)} onChange={() => toggle(c.id)} /> {c.name}</label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="nw-note">Ferramentas</legend>
        <div className="au-checks">
          <label><input type="checkbox" checked={lighthouse} onChange={(e) => setLighthouse(e.target.checked)} /> Lighthouse</label>
          <label><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> IA (texto e usabilidade)</label>
          <label><input type="checkbox" checked={externalLinks} onChange={(e) => setExternalLinks(e.target.checked)} /> Links externos</label>
        </div>
      </fieldset>
      <fieldset>
        <legend className="nw-note">AdSense</legend>
        <label className="au-inline"><input type="checkbox" checked={adsense} onChange={(e) => setAdsense(e.target.checked)} /> Avaliar a prontidão para o Google AdSense</label>
        <p className="nw-note">Não é uma categoria: sai como uma seção à parte do relatório, com veredito, vetos e 9 critérios. Lê o site inteiro pelos sitemaps, então demora mais.</p>
        {adsense && (
          <>
            <label>
              <span className="nw-note">Fase</span>
              <select className="nw-field" value={phase} onChange={(e) => setPhase(Number(e.target.value) as AdsensePhase)}>
                {ADSENSE_PHASES.map((p) => <option key={p} value={p}>{ADSENSE_PHASE_LABEL[p]}</option>)}
              </select>
            </label>
            <label>
              <span className="nw-note">Publisher ID (opcional)</span>
              <input className="nw-field font-mono text-sm" value={publisherId} onChange={(e) => setPublisherId(e.target.value)} placeholder="ca-pub-0000000000000000" />
            </label>
            <label>
              <span className="nw-note">Export do Search Console no PC (opcional)</span>
              <input className="nw-field font-mono text-sm" value={searchConsole} onChange={(e) => setSearchConsole(e.target.value)} placeholder="G:\dados\search-console" />
            </label>
            <label>
              <span className="nw-note">Revisão humana no PC (opcional, JSON)</span>
              <input className="nw-field font-mono text-sm" value={review} onChange={(e) => setReview(e.target.value)} placeholder="G:\dados\revisao-adsense.json" />
            </label>
            <p className="nw-note">Sem o Search Console a nota fica provisória, com teto de 84. Caminhos relativos partem da pasta do auditor.</p>
          </>
        )}
      </fieldset>
      {error && <p role="alert" className="text-err">{error}</p>}
      <div className="nw-switches">
        <button type="button" className="nw-control" disabled={busy} onClick={onCancel}>Cancelar</button>
        <button type="submit" className="nw-control nw-primary" disabled={busy}>{busy ? 'Salvando…' : site ? 'Salvar' : 'Adicionar site'}</button>
      </div>
    </form>
  );
}

function ImportForm({ sites, onDone, onCancel }: { sites: AuditSite[]; onDone(run: AuditRun, site: AuditSite): void; onCancel(): void }) {
  const [file, setFile] = useState<File | null>(null);
  const [site, setSite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return setError('Escolha um report.json.');
    setBusy(true);
    setError(null);
    try {
      const report = parseReportFile(await file.text());
      const result = await api.importAudit(report, site || undefined);
      onDone(result.run, result.site);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="au-form" onSubmit={submit} aria-label="Importar relatório">
      <p className="nw-note">Envie um report.json gerado pelo auditor no PC (pasta reports/). Ele entra no histórico do site com o mesmo endereço, ou cria um site novo.</p>
      <label>
        <span className="nw-note">Arquivo</span>
        <input type="file" accept="application/json,.json" className="nw-field" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <label>
        <span className="nw-note">Site</span>
        <select className="nw-field" value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">Pelo endereço do relatório</option>
          {sites.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-err">{error}</p>}
      <div className="nw-switches">
        <button type="button" className="nw-control" disabled={busy} onClick={onCancel}>Cancelar</button>
        <button type="submit" className="nw-control nw-primary" disabled={busy}>{busy ? 'Enviando…' : 'Importar'}</button>
      </div>
    </form>
  );
}

function SiteCard({ site, busy, onRun, onCancel, onEdit, onDelete }: {
  site: AuditSite; busy: boolean; onRun(): void; onCancel(run: AuditRun): void; onEdit(): void; onDelete(): void;
}) {
  const open = isOpen(site.lastRun) ? site.lastRun : null;
  const scored = site.lastScored;
  const failed = site.lastRun && !open && site.lastRun.status !== 'done' ? site.lastRun : null;
  return (
    <li className="nw-card au-site">
      <div className="au-site-head">
        <ScoreBadge score={scored?.score} grade={scored?.grade} />
        <div className="min-w-0 flex-1">
          <p className="au-site-name">{site.name}</p>
          <p className="au-url">{site.url}</p>
          <p className="nw-note">{scored ? `Última nota ${formatAgo(scored.finishedAt ?? scored.createdAt)}` : 'Ainda sem auditoria'}</p>
          {site.options.adsense && <div className="au-chips mt-1"><span className="au-chip">AdSense</span></div>}
        </div>
      </div>
      {open && (
        <div className="grid gap-1.5">
          <p className="text-signal text-sm" role="status">
            {open.cancelRequested ? 'Cancelando…' : RUN_STATUS[open.status]}{open.status === 'running' && open.runner ? ` em @${open.runner}` : ''}
          </p>
          <RunLog run={open} />
        </div>
      )}
      {failed && <p className="text-err text-sm">{RUN_STATUS[failed.status]}{failed.error ? `: ${failed.error}` : ''}</p>}
      <div className="au-actions">
        {open ? (
          <button type="button" className="nw-control" disabled={busy || open.cancelRequested} onClick={() => onCancel(open)}>
            <Square className="size-4" aria-hidden /> Cancelar
          </button>
        ) : (
          <button type="button" className="nw-control nw-primary" disabled={busy} onClick={onRun}>
            <Play className="size-4" aria-hidden /> Auditar agora
          </button>
        )}
        {scored && <Link className="nw-control" to={`/auditoria/r/${scored.id}`}>Ver relatório</Link>}
        {open && <Link className="nw-link" to={`/auditoria/r/${open.id}`}>Acompanhar</Link>}
        <button type="button" className="nw-control" onClick={onEdit} aria-label={`Editar ${site.name}`}><Pencil className="size-4" aria-hidden /></button>
        <button type="button" className="nw-control" disabled={!!open} onClick={onDelete} aria-label={`Excluir ${site.name}`}><Trash2 className="size-4" aria-hidden /></button>
      </div>
    </li>
  );
}

type Flow = { kind: 'new' } | { kind: 'edit'; site: AuditSite } | { kind: 'delete'; site: AuditSite } | { kind: 'import' };

export function AuditsView() {
  const audits = useAudits();
  const { data } = audits;
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sites = useMemo(() => sortSites(data.sites), [data.sites]);
  const names = useMemo(() => new Map(data.sites.map((s) => [s.slug, s.name])), [data.sites]);
  const online = data.runners.filter((r) => isRunnerOnline(r.seenAt));

  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const close = () => setFlow(null);

  return (
    <div className="nw-page">
      <header className="nw-heading">
        <h1>Auditoria</h1>
        <div className="nw-switches">
          <button type="button" className="nw-control" aria-haspopup="dialog" onClick={() => setFlow({ kind: 'import' })}>
            <FileUp className="size-4" aria-hidden /> Importar relatório
          </button>
          <button type="button" className="nw-control nw-primary" aria-haspopup="dialog" onClick={() => setFlow({ kind: 'new' })}>
            <Plus className="size-4" aria-hidden /> Novo site
          </button>
        </div>
      </header>

      <section className="nw-card au-runner" aria-label="Executor no PC">
        <span className={`au-dot ${online.length ? 'au-dot--on' : ''}`} aria-hidden />
        {online.length ? (
          <span>Executor ligado: {online.map((r) => `@${r.slug}`).join(', ')}</span>
        ) : (
          <>
            <span>Nenhum executor ligado. As auditorias ficam na fila até ele rodar no PC.</span>
            <code className="au-log w-full">{runnerCommand(hubOrigin())}</code>
            <span className="nw-note">Rode na pasta do agent-hub, com o token de um agente de <Link className="nw-link" to="/conexoes">Conexões</Link>.</span>
          </>
        )}
      </section>

      {error && <p role="alert" className="text-err">{error}</p>}
      {audits.error && <p role="alert" className="text-err">{audits.error}</p>}
      {audits.loading && <LoadingRows label="Carregando auditorias" />}

      {!audits.loading && !sites.length && <EmptyState title="Nenhum site ainda." hint="Adicione um site ou importe um report.json." />}

      {sites.length > 0 && (
        <section aria-label="Sites">
          <ul className="au-sites">
            {sites.map((site) => (
              <SiteCard
                key={site.slug}
                site={site}
                busy={busy}
                onRun={() => act(async () => audits.applyRun(await api.queueAudit(site.slug)))}
                onCancel={(run) => act(async () => audits.applyRun(await api.cancelAudit(run.id)))}
                onEdit={() => setFlow({ kind: 'edit', site })}
                onDelete={() => setFlow({ kind: 'delete', site })}
              />
            ))}
          </ul>
        </section>
      )}

      {data.runs.length > 0 && (
        <section aria-label="Últimas auditorias" className="grid gap-2">
          <h2 className="eyebrow">Últimas auditorias</h2>
          <ul className="au-runs">
            {data.runs.map((run) => (
              <li key={run.id} className="nw-card au-run">
                <Link className="nw-link min-w-0 truncate" to={`/auditoria/r/${run.id}`}>{names.get(run.siteSlug) ?? run.siteSlug}</Link>
                <span className={run.status === 'failed' ? 'text-err' : run.status === 'done' ? '' : 'text-signal'}>
                  {RUN_STATUS[run.status]}{run.origin === 'import' ? ' (importada)' : ''}
                </span>
                <strong className={TONE_TEXT[scoreTone(run.score)]}>{shownScore(run.score)}{run.grade ? ` ${run.grade}` : ''}</strong>
                <span className="nw-note">{formatAgo(run.finishedAt ?? run.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {flow && (
        <Sheet
          key={flow.kind}
          locked={busy}
          onClose={close}
          title={flow.kind === 'new' ? 'Novo site' : flow.kind === 'edit' ? `Editar ${flow.site.name}` : flow.kind === 'delete' ? 'Excluir site' : 'Importar relatório'}
        >
          {flow.kind === 'new' && <SiteForm onCancel={close} onSaved={(site) => { audits.putSite(site); close(); }} />}
          {flow.kind === 'edit' && <SiteForm site={flow.site} onCancel={close} onSaved={(site) => { audits.putSite(site); close(); }} />}
          {flow.kind === 'import' && <ImportForm sites={data.sites} onCancel={close} onDone={() => { audits.reload(); close(); }} />}
          {flow.kind === 'delete' && (
            <div className="grid gap-3">
              <p>Excluir <strong>{flow.site.name}</strong> apaga também o histórico de auditorias dele no hub. Os relatórios no PC continuam lá.</p>
              {error && <p role="alert" className="text-err">{error}</p>}
              <div className="nw-switches">
                <button type="button" className="nw-control" disabled={busy} onClick={close}>Cancelar</button>
                <button type="button" className="nw-control nw-primary" disabled={busy} onClick={() => act(async () => {
                  await api.deleteAuditSite(flow.site.slug);
                  audits.removeSite(flow.site.slug);
                  close();
                })}>{busy ? 'Excluindo…' : 'Excluir'}</button>
              </div>
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
