import type { AdsenseCriterion, AdsenseReviewItem, AuditAdsense } from '../../shared/types';
import {
  ADSENSE_ALERT, ADSENSE_CRITERION_STATUS, ADSENSE_THRESHOLDS, ADSENSE_VETO, adsenseTone, checkStatus, points, scoreTone, shownScore, TONE_TEXT,
} from '../lib/audits';

const TONE_CLASS = { pass: 'text-ok', warn: 'text-signal', fail: 'text-err' } as const;

export function adsenseScoreClass(adsense: AuditAdsense) {
  return adsense.verdict.score === null ? TONE_TEXT.none : TONE_CLASS[adsenseTone(adsense.verdict)];
}

function ListMore({ label, values, limit = 30 }: { label: string; values?: unknown[]; limit?: number }) {
  if (!values?.length) return null;
  return (
    <details className="mt-1">
      <summary className="nw-note cursor-pointer">{values.length} {label}</summary>
      <ul className="nw-note mt-1 grid gap-0.5">
        {values.slice(0, limit).map((v, i) => <li key={i} className="break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</li>)}
      </ul>
    </details>
  );
}

function scoreLabel(adsense: AuditAdsense) {
  const { verdict } = adsense;
  if (!verdict.provisional) return 'nota final';
  return `provisória, teto ${verdict.cap ?? adsense.provisionalCap ?? 84}${verdict.capped && verdict.rawScore !== null ? ` (sem o teto seria ${verdict.rawScore})` : ''}`;
}

export function AdsenseSummary({ adsense, onOpen }: { adsense: AuditAdsense; onOpen(): void }) {
  const { verdict, vetoes, review } = adsense;
  const failed = vetoes.filter((v) => v.status === 'fail').length;
  return (
    <section className="nw-card au-hero" aria-label="Prontidão para o AdSense">
      <span className={`au-score au-score--big ${adsenseScoreClass(adsense)}`} aria-label={verdict.score === null ? 'AdSense sem nota' : `AdSense nota ${verdict.score}`}>
        <strong>{shownScore(verdict.score)}</strong>
        <span>AdSense</span>
      </span>
      <div className="grid gap-1">
        <p className="text-lg font-semibold">Prontidão para o AdSense</p>
        <p><span className={`au-chip au-chip--${adsenseTone(verdict)}`}>{verdict.label}</span></p>
        <p className="nw-note">
          {scoreLabel(adsense)} · {failed} {failed === 1 ? 'veto' : 'vetos'}
          {review.pending.length ? ` · ${review.pending.length} pendente(s) de revisão humana` : ''}
        </p>
        <button type="button" className="nw-link w-fit" onClick={onOpen}>Ver avaliação AdSense</button>
      </div>
    </section>
  );
}

function ReviewList({ items }: { items: AdsenseReviewItem[] }) {
  return (
    <ul className="au-list">
      {items.map((item) => (
        <li key={item.id} className="au-item">
          <strong className="text-sm">{item.title}</strong>
          {item.url && <span className="au-url">{item.url}</span>}
          {item.details && <p className="nw-note">{item.details}</p>}
          {item.note && <p className="text-sm">{item.note}</p>}
          <code className="nw-note">{item.id}</code>
          <ListMore label="pista(s) para conferir" values={item.hints} />
        </li>
      ))}
    </ul>
  );
}

function CriterionChecks({ criterion }: { criterion: AdsenseCriterion }) {
  return (
    <details>
      <summary className="nw-note cursor-pointer">{criterion.checks.length} {criterion.checks.length === 1 ? 'verificação' : 'verificações'}</summary>
      <ul className="au-list mt-2">
        {criterion.checks.map((check) => {
          const status = criterion.status === 'na' && check.score === null ? { key: 'skip', label: 'Não se aplica' } : checkStatus(check);
          return (
            <li key={check.id} className="au-item">
              <span className="flex flex-wrap items-center gap-2">
                <span className={`au-chip au-chip--${status.key}`}>{status.label}</span>
                <strong className="text-sm">{check.title}</strong>
                <span className="nw-note">{check.score === null ? '–' : Math.round(check.score * 100)} · peso {check.weight}</span>
              </span>
              {check.details && <p className="nw-note">{check.details}</p>}
              {check.score !== null && check.score < 1 && check.recommendation && <p className="text-sm">{check.recommendation}</p>}
              {check.score !== null && check.score < 1 && <ListMore label="página(s)" values={check.pages} />}
              <ListMore label="ocorrência(s)" values={check.items} />
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function AdsenseDetail({ adsense }: { adsense: AuditAdsense }) {
  const { verdict, vetoes, criteria, review, alerts } = adsense;
  return (
    <div id="adsense" className="grid gap-3">
      <section className="nw-card au-section" aria-label="Veredito AdSense">
        <h2>Prontidão para o AdSense</h2>
        <p><span className={`au-chip au-chip--${adsenseTone(verdict)}`}>{verdict.label}</span></p>
        <p>
          <strong className={adsenseScoreClass(adsense)}>Nota {shownScore(verdict.score)}/100</strong>
          <span className="nw-note"> · {scoreLabel(adsense)} · Fase {adsense.phase}{adsense.publisherId ? ` · ${adsense.publisherId}` : ''}{adsense.inventory?.htmlPages !== undefined ? ` · ${adsense.inventory.htmlPages} páginas no inventário` : ''}</span>
        </p>
        {review.pending.length > 0 && (
          <p className="text-signal text-sm">Esta nota não quer dizer que o site está limpo: {review.pending.length} item(ns) aguardam revisão humana e podem virar veto.</p>
        )}
        {verdict.notMeasured.length > 0 && <ListMore label="item(ns) não medidos (por isso a nota é provisória)" values={verdict.notMeasured} limit={60} />}
        {adsense.inventory?.truncated && <p className="text-signal text-sm">O inventário parou no limite de páginas: o resultado é parcial.</p>}
        <p className="nw-note">{ADSENSE_THRESHOLDS}</p>
      </section>

      <section className="nw-card au-section" aria-label="Vetos AdSense">
        <h2>Bloqueios duros (vetos)</h2>
        <p className="nw-note">Não têm peso: um veto reprova o site seja qual for a nota.</p>
        <ul className="au-list">
          {vetoes.map((veto) => {
            const status = ADSENSE_VETO[veto.status] ?? ADSENSE_VETO.not_measured;
            return (
              <li key={veto.id} className="au-item">
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`au-chip au-chip--${status.key}`}>{status.label}</span>
                  <strong className="text-sm">{veto.title}</strong>
                  {veto.source && <span className="au-chip">{veto.source}</span>}
                </span>
                {veto.details && <p className="nw-note">{veto.details}</p>}
                {veto.status !== 'pass' && veto.recommendation && <p className="text-sm">{veto.recommendation}</p>}
                <ListMore label="evidência(s)" values={veto.evidence} />
              </li>
            );
          })}
        </ul>
      </section>

      <section className="nw-card au-section" aria-label="Critérios AdSense">
        <h2>Nota ponderada: {criteria.length} critérios</h2>
        <p className="nw-note">"Perdeu" é quanto o critério tirou dos 100 pontos. Critério não medido sai da conta e o peso vai para os outros, com a nota provisória.</p>
        <div className="au-table-wrap">
          <table className="au-table">
            <caption className="sr-only">Critérios da avaliação AdSense</caption>
            <thead>
              <tr><th>#</th><th>Critério</th><th className="au-num">Peso</th><th className="au-num">Nota</th><th className="au-num">Perdeu</th></tr>
            </thead>
            <tbody>
              {criteria.map((criterion, index) => (
                <tr key={criterion.id}>
                  <td className="au-num">{index + 1}</td>
                  <td>
                    <span className="font-semibold">{criterion.name}</span>
                    <span className="nw-note block">{ADSENSE_CRITERION_STATUS[criterion.status] ?? criterion.status}</span>
                    <CriterionChecks criterion={criterion} />
                  </td>
                  <td className="au-num">{criterion.weight}</td>
                  <td className={`au-num ${TONE_TEXT[scoreTone(criterion.score)]}`}>{shownScore(criterion.score)}</td>
                  <td className="au-num">{criterion.lost ? <span className="text-err">−{points(criterion.lost)}</span> : criterion.score === null ? 'redistribuído' : '0'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="nw-card au-section" aria-label="Revisão humana AdSense">
        <h2>Pendentes de revisão humana ({review.pending.length})</h2>
        <p className="nw-note">Itens que o auditor não prova sozinho ("não medido, revisão humana"). Só viram veto se alguém confirmar. Para registrar a decisão, liste o código de cada item num JSON com status "confirmed" (vira veto) ou "cleared" (liberado) e informe o caminho no campo de revisão humana do site.</p>
        {review.pending.length ? <ReviewList items={review.pending} /> : <p className="nw-note">Nenhum item pendente.</p>}
        {review.confirmed.length > 0 && (<><h3 className="font-semibold">Confirmados (viraram veto)</h3><ReviewList items={review.confirmed} /></>)}
        {review.cleared.length > 0 && (
          <details>
            <summary className="nw-note cursor-pointer">{review.cleared.length} liberado(s)</summary>
            <div className="mt-2"><ReviewList items={review.cleared} /></div>
          </details>
        )}
      </section>

      {alerts.length > 0 && (
        <section className="nw-card au-section" aria-label="Alertas AdSense">
          <h2>Alertas (não vetam)</h2>
          <ul className="au-list">
            {alerts.map((alert) => (
              <li key={alert.id} className="au-item">
                <span><span className={`au-chip au-chip--${ADSENSE_ALERT[alert.level] ?? 'skip'}`}>{alert.title}</span></span>
                {alert.details && <p className="nw-note">{alert.details}</p>}
                {alert.level !== 'ok' && alert.recommendation && <p className="text-sm">{alert.recommendation}</p>}
                <ListMore label="página(s)" values={alert.pages} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {!!adsense.notes?.length && (
        <section className="nw-card au-section" aria-label="Observações AdSense">
          <h2>Observações da avaliação AdSense</h2>
          <ul className="nw-note grid gap-1">{adsense.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </section>
      )}
    </div>
  );
}
