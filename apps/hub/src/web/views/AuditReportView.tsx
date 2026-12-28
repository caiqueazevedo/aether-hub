import { ArrowLeft, Play, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { AuditCategory, AuditReport, AuditResponsiveData, AuditRun } from '../../shared/types';
import { useAuditRun } from '../hooks/audits';
import { api } from '../lib/api';
import {
  checkStatus, EFFORT_LABEL, explainChecks, formatDelta, IMPACT_LABEL, isOpen, overallLosses, points, RUN_STATUS,
  scoreDelta, scoreTone, shownScore, SOURCE_LABEL, TONE_TEXT,
} from '../lib/audits';
import { formatAgo, formatDuration } from '../lib/format';
import { AdsenseDetail, adsenseScoreClass, AdsenseSummary } from './AdsenseSection';
import { RunLog, ScoreBadge } from './AuditsView';
import { LoadingRows } from './WorkspaceParts';
import './audits.css';

const ADSENSE_TAB = '__adsense';

function Delta({ current, previous }: { current: number | null | undefined; previous: number | null | undefined }) {
  const delta = scoreDelta(current, previous);
  if (delta === null) return null;
  const tone = delta > 0 ? 'text-ok' : delta < 0 ? 'text-err' : 'nw-note';
  return <span className={`text-sm ${tone}`} title="Comparado à auditoria anterior">{formatDelta(delta)}</span>;
}

function isResponsive(data: AuditCategory['data']): data is AuditResponsiveData {
  return !!data && (data as { kind?: string }).kind === 'responsive' && Array.isArray((data as AuditResponsiveData).scenarios);
}

function ResponsiveMatrix({ data }: { data: AuditResponsiveData }) {
  const classes = Object.entries(data.classes ?? {});
  const failing = data.scenarios.filter((s) => s.pages.some((p) => p.error || Object.values(p.checks ?? {}).some((v) => v === 'fail')));
  const title = new Map(data.checkIds.map((c) => [c.id, c.title]));
  return (
    <div className="grid gap-3">
      {classes.length > 0 && (
        <div className="au-table-wrap">
          <table className="au-table">
            <caption className="sr-only">Cenários aprovados por tipo de aparelho</caption>
            <thead><tr><th>Aparelho</th><th className="au-num">Aprovados</th><th className="au-num">Retrato</th><th className="au-num">Paisagem</th></tr></thead>
            <tbody>
              {classes.map(([id, c]) => (
                <tr key={id}>
                  <td>{c.name}</td>
                  <td className={`au-num ${c.passed === c.scenarios ? 'text-ok' : 'text-err'}`}>{c.passed}/{c.scenarios}</td>
                  <td className="au-num">{c.portrait}</td>
                  <td className="au-num">{c.landscape}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {failing.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">{failing.length} cenários com falha</summary>
          <ul className="au-list mt-2">
            {failing.map((s) => {
              const failed = new Set(s.pages.flatMap((p) => Object.entries(p.checks ?? {}).filter(([, v]) => v === 'fail').map(([k]) => k)));
              const errors = s.pages.map((p) => p.error).filter(Boolean);
              return (
                <li key={s.id ?? s.label} className="au-item">
                  <strong className="text-sm">{s.label} <span className="nw-note">{s.viewport.width}×{s.viewport.height}</span></strong>
                  <div className="au-chips">{[...failed].map((id) => <span key={id} className="au-chip au-chip--fail">{title.get(id) ?? id}</span>)}</div>
                  {errors.length > 0 && <p className="text-err text-xs">{errors.join(' · ')}</p>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {!!data.errors?.length && <p className="text-err text-sm">{data.errors.join(' · ')}</p>}
    </div>
  );
}

function CategoryDetail({ report, category, previous }: { report: AuditReport; category: AuditCategory; previous?: number | null }) {
  const checks = useMemo(() => explainChecks(report, category), [report, category]);
  const missing = checks.filter((c) => c.score !== null && c.score < 1);
  return (
    <section className="nw-card au-section" aria-label={`Detalhes de ${category.name}`}>
      <div className="flex flex-wrap items-center gap-3">
        <ScoreBadge score={category.score} grade={category.grade} />
        <div>
          <h2>{category.name} <Delta current={category.score} previous={previous} /></h2>
          <p className="nw-note">
            {category.score === null ? 'Não avaliada nesta execução.' : missing.length ? `Faltam ${points(100 - (category.score ?? 0))} pontos, em ${missing.length} ${missing.length === 1 ? 'verificação' : 'verificações'}.` : 'Tudo certo nesta categoria.'}
          </p>
        </div>
      </div>
      {isResponsive(category.data) && <ResponsiveMatrix data={category.data} />}
      <div className="au-table-wrap">
        <table className="au-table">
          <caption className="sr-only">Verificações de {category.name}</caption>
          <thead>
            <tr>
              <th>Verificação</th><th>Situação</th><th className="au-num">Nota</th><th className="au-num">Peso</th><th className="au-num">Perdeu</th><th>Para chegar a 100</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((check) => {
              const status = checkStatus(check);
              return (
                <tr key={check.id}>
                  <td>
                    <span className="font-semibold">{check.title}</span>
                    <div className="au-chips mt-1">
                      {check.impact && <span className="au-chip">Impacto {IMPACT_LABEL[check.impact] ?? check.impact}</span>}
                      {check.effort && <span className="au-chip">Esforço {EFFORT_LABEL[check.effort] ?? check.effort}</span>}
                      {check.source && <span className="au-chip">{SOURCE_LABEL[check.source] ?? check.source}</span>}
                    </div>
                  </td>
                  <td><span className={`au-chip au-chip--${status.key}`}>{status.label}</span></td>
                  <td className="au-num">{check.score === null ? '–' : Math.round(check.score * 100)}</td>
                  <td className="au-num">{check.weightShare ? `${points(check.weightShare)}%` : '–'}</td>
                  <td className="au-num">
                    {check.lost ? <span className="text-err">−{points(check.lost)}</span> : '–'}
                    {check.lostOverall ? <span className="nw-note block">−{points(check.lostOverall)} geral</span> : null}
                  </td>
                  <td>
                    <p>{check.toReach100}</p>
                    {!!check.pages?.length && check.score !== null && check.score < 1 && (
                      <details className="mt-1">
                        <summary className="nw-note cursor-pointer">{check.pages.length} {check.pages.length === 1 ? 'página' : 'páginas'}</summary>
                        <ul className="nw-note mt-1 grid gap-0.5">{check.pages.slice(0, 20).map((p) => <li key={p} className="break-all">{p}</li>)}</ul>
                      </details>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OpenRun({ run, onCancel, busy }: { run: AuditRun; onCancel(): void; busy: boolean }) {
  return (
    <section className="nw-card au-section" aria-label="Andamento">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-signal" role="status">
          {run.cancelRequested ? 'Cancelando…' : RUN_STATUS[run.status]}
          {run.startedAt ? ` há ${formatDuration(Date.now() - run.startedAt)}` : ''}
          {run.runner ? ` em @${run.runner}` : ''}
        </p>
        <button type="button" className="nw-control" disabled={busy || run.cancelRequested} onClick={onCancel}>
          <Square className="size-4" aria-hidden /> Cancelar
        </button>
      </div>
      <RunLog run={run} />
    </section>
  );
}

export function AuditReportView() {
  const { runId = '' } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useAuditRun(runId);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try {
      await work();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <LoadingRows label="Carregando relatório" />;
  if (error || !data) return <div className="nw-page"><p role="alert" className="text-err">{error ?? 'Auditoria não encontrada.'}</p><Link className="nw-link" to="/auditoria">Voltar para Auditoria</Link></div>;

  const { run, site, report, previous } = data;
  const prevScore = (id: string) => previous?.categories.find((c) => c.id === id)?.score ?? null;
  const losses = report ? overallLosses(report) : [];
  const categories = report ? [...report.categories].sort((a, b) => (a.score ?? 101) - (b.score ?? 101)) : [];
  const adsense = report?.adsense ?? null;
  const showAdsense = !!adsense && selected === ADSENSE_TAB;
  const current = report?.categories.find((c) => c.id === selected) ?? categories.find((c) => c.score !== null && c.score < 100) ?? categories[0];
  const openAdsense = () => {
    setSelected(ADSENSE_TAB);
    requestAnimationFrame(() => document.getElementById('adsense')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
  };
  const improvements = (report?.improvements ?? []).slice(0, 10);

  return (
    <div className="nw-page">
      <Link className="nw-link w-fit" to="/auditoria"><ArrowLeft className="size-4" aria-hidden /> Auditoria</Link>
      <header className="nw-heading">
        <div className="min-w-0">
          <h1>{site.name}</h1>
          <p className="au-url">{report?.url ?? site.url}</p>
        </div>
        {!isOpen(run) && (
          <button type="button" className="nw-control nw-primary" disabled={busy} onClick={() => act(async () => {
            const next = await api.queueAudit(site.slug);
            navigate(`/auditoria/r/${next.id}`);
          })}>
            <Play className="size-4" aria-hidden /> Auditar de novo
          </button>
        )}
      </header>
      {actionError && <p role="alert" className="text-err">{actionError}</p>}

      {isOpen(run) && <OpenRun run={run} busy={busy} onCancel={() => act(async () => { await api.cancelAudit(run.id); reload(); })} />}
      {(run.status === 'failed' || run.status === 'cancelled') && (
        <section className="nw-card au-section" aria-label="Resultado">
          <p className={run.status === 'failed' ? 'text-err' : 'nw-note'}>{RUN_STATUS[run.status]}{run.error ? `: ${run.error}` : ''}</p>
          <RunLog run={run} />
        </section>
      )}

      {report && (
        <>
          <section className="nw-card au-hero" aria-label="Nota geral">
            <ScoreBadge big score={report.overall.score} grade={report.overall.grade} />
            <div className="grid gap-1">
              <p className="text-lg font-semibold">Nota geral <Delta current={report.overall.score} previous={previous?.score} /></p>
              <p className="nw-note">
                {run.origin === 'import' ? 'Importada' : 'Auditada'} {formatAgo(run.finishedAt ?? run.createdAt)}
                {report.pagesAudited ? ` · ${report.pagesAudited.length} ${report.pagesAudited.length === 1 ? 'página' : 'páginas'}` : ''}
                {report.mode ? ` · modo ${report.mode}` : ''}
              </p>
              {previous && <p className="nw-note">Anterior: {shownScore(previous.score)} {previous.grade ?? ''}, {formatAgo(previous.finishedAt ?? previous.createdAt)}. <Link className="nw-link" to={`/auditoria/r/${previous.id}`}>Abrir</Link></p>}
            </div>
          </section>

          {adsense && <AdsenseSummary adsense={adsense} onOpen={openAdsense} />}

          {losses.length > 0 && (
            <section className="nw-card au-section" aria-label="O que faltou para 100">
              <h2>O que faltou para 100</h2>
              <ul className="au-list">
                {losses.map(({ category, lost }) => (
                  <li key={category.id} className="au-item">
                    <button type="button" className="flex items-center justify-between gap-3 text-left" onClick={() => setSelected(category.id)}>
                      <span>{category.name} <span className={`text-sm ${TONE_TEXT[scoreTone(category.score)]}`}>{shownScore(category.score)}</span></span>
                      <span className="text-err text-sm">−{points(lost)} na nota geral</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Categorias" className="grid gap-2">
            <h2 className="eyebrow">Categorias</h2>
            <div className="au-grid">
              {categories.map((c) => (
                <button key={c.id} type="button" className="au-cat" aria-pressed={!showAdsense && current?.id === c.id} onClick={() => setSelected(c.id)}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{c.name}</span>
                    <span className={TONE_TEXT[scoreTone(c.score)]}><strong>{shownScore(c.score)}</strong> <Delta current={c.score} previous={prevScore(c.id)} /></span>
                  </span>
                  <span className={`au-bar ${TONE_TEXT[scoreTone(c.score)]}`} aria-hidden><span style={{ width: `${c.score ?? 0}%` }} /></span>
                </button>
              ))}
              {adsense && (
                <button type="button" className="au-cat au-cat--adsense" aria-pressed={showAdsense} onClick={() => setSelected(ADSENSE_TAB)}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold">AdSense</span>
                    <span className={adsenseScoreClass(adsense)}><strong>{shownScore(adsense.verdict.score)}</strong></span>
                  </span>
                  <span className="nw-note">Avaliação à parte, fora da nota geral</span>
                </button>
              )}
            </div>
          </section>

          {improvements.length > 0 && (
            <section className="nw-card au-section" aria-label="O que fazer primeiro">
              <h2>O que fazer primeiro</h2>
              <ol className="au-list">
                {improvements.map((item) => (
                  <li key={`${item.category}-${item.id}`} className="au-item">
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <strong>{item.title}</strong>
                      <span className="text-ok text-sm">+{points(item.overallGain)} na nota geral</span>
                    </span>
                    <div className="au-chips">
                      <span className="au-chip">{item.categoryName}</span>
                      <span className="au-chip">Impacto {IMPACT_LABEL[item.impact] ?? item.impact}</span>
                      <span className="au-chip">Esforço {EFFORT_LABEL[item.effort] ?? item.effort}</span>
                    </div>
                    {item.recommendation && <p className="text-sm">{item.recommendation}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {showAdsense && adsense ? <AdsenseDetail adsense={adsense} /> : current && <CategoryDetail report={report} category={current} previous={prevScore(current.id)} />}

          {!!report.notes?.length && (
            <section className="nw-card au-section" aria-label="Observações">
              <h2>Observações</h2>
              <ul className="nw-note grid gap-1">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          )}

          {!!report.pagesAudited?.length && (
            <details className="nw-card au-section">
              <summary className="cursor-pointer font-semibold">Páginas auditadas ({report.pagesAudited.length})</summary>
              <ul className="nw-note grid gap-1">
                {report.pagesAudited.map((p) => <li key={p.url} className="break-all">{p.status ? `${p.status} · ` : ''}{p.title ? `${p.title} · ` : ''}{p.finalUrl ?? p.url}</li>)}
              </ul>
            </details>
          )}
        </>
      )}

      {run.status === 'done' && !report && <p className="nw-note">O relatório desta auditoria não está mais no hub.</p>}
    </div>
  );
}
