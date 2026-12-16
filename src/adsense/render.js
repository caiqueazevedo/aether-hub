const VETO_LABEL = { pass: ['pass', 'OK'], fail: ['fail', 'Veto'], review: ['warn', 'Revisão humana'], not_measured: ['skip', 'Não medido'] };
const CRITERION_LABEL = { measured: 'medido', partial: 'parte não medida', not_measured: 'não medido', na: 'não se aplica' };
const ALERT_TONE = { danger: 'fail', warning: 'warn', info: 'skip', ok: 'pass' };

const list = (escape, title, values, limit = 40) => (values?.length ? `<details><summary>${values.length} ${title}</summary><ul>${values.slice(0, limit).map((value) => `<li>${escape(value)}</li>`).join('')}</ul></details>` : '');

function checkStatus(item) {
  if (item.score === null) return item.source === 'na' ? ['skip', 'Não se aplica'] : ['skip', 'Não medido'];
  return item.score >= 1 ? ['pass', 'OK'] : item.score >= 0.5 ? ['warn', 'Atenção'] : ['fail', 'Falhou'];
}

export function verdictTone(verdict) {
  if (verdict.blocked || verdict.band === 'nao-reenviar') return 'fail';
  if (verdict.band === 'pronto' && verdict.clean) return 'pass';
  return 'warn';
}

export function renderAdsense(adsense, { escape, panel = 'panel', link = null } = {}) {
  const { verdict, vetoes, criteria, review, alerts } = adsense;
  const score = verdict.score === null ? '–' : verdict.score;
  const head = `<section class="${panel} adsense-verdict" id="adsense">
  <h2>Prontidão para o AdSense</h2>
  <p><span class="pill ${verdictTone(verdict)}">${escape(verdict.label)}</span></p>
  <p><strong>Nota ${score}/100</strong>${verdict.provisional ? ` <span class="pill warn">provisória</span> com teto de ${verdict.cap}${verdict.capped ? ` (sem o teto seria ${verdict.rawScore})` : ''}` : ''} · Fase ${adsense.phase}${adsense.publisherId ? ` · ${escape(adsense.publisherId)}` : ''} · ${adsense.inventory.htmlPages} páginas no inventário, de ${adsense.inventory.sitemaps.length} sitemap(s)</p>
  ${review.pending.length ? `<p><strong>Esta nota não quer dizer que o site está limpo:</strong> ${review.pending.length} item(ns) aguardam revisão humana e podem virar veto.</p>` : ''}
  ${verdict.notMeasured.length ? `<details><summary>${verdict.notMeasured.length} item(ns) não medidos (por isso a nota é provisória)</summary><ul>${verdict.notMeasured.map((item) => `<li>${escape(item)}</li>`).join('')}</ul></details>` : ''}
  <p class="muted">Limiares: abaixo de 60, não reenviar · 60 a 74, corrigir primeiro · 75 a 84, reenvio condicional sem bloqueios duros · 85 ou mais, pronto para reenviar. Qualquer veto bloqueia, seja qual for a nota.</p>
</section>`;

  const vetoRows = vetoes.map((veto) => {
    const [tone, label] = VETO_LABEL[veto.status];
    return `<tr><td><span class="pill ${tone}">${label}</span></td><td><strong>${escape(veto.title)}</strong><p class="muted">${escape(veto.details)}</p>${veto.status !== 'pass' && veto.recommendation ? `<p>${escape(veto.recommendation)}</p>` : ''}${list(escape, 'evidência(s)', veto.evidence)}</td><td class="muted">${escape(veto.source)}</td></tr>`;
  }).join('');
  const vetoSection = `<section class="${panel}"><h2>Bloqueios duros (vetos)</h2><p class="muted">Não têm peso: um veto reprova o site independentemente da nota. Só a política de privacidade sem os cookies de anúncios do Google veta entre as páginas de confiança; Sobre, Contato e Termos descontam no critério 4.</p><div class="table-wrap"><table><thead><tr><th>Status</th><th>Bloqueio</th><th>Fonte</th></tr></thead><tbody>${vetoRows}</tbody></table></div></section>`;

  const reviewItem = (item) => `<li><strong>${escape(item.title)}</strong>${item.url ? ` <span class="muted">${escape(item.url)}</span>` : ''}<br><span class="muted">${escape(item.details)}</span> <code>${escape(item.id)}</code>${item.hints?.length ? list(escape, 'pista(s) para conferir', item.hints) : ''}</li>`;
  const reviewSection = `<section class="${panel}" id="adsense-revisao"><h2>Pendentes de revisão humana (${review.pending.length})</h2>
  <p class="muted">Itens que o auditor não prova sozinho. Só viram veto se alguém confirmar. Para registrar a decisão, liste o código de cada item num JSON com status "confirmed" (vira veto) ou "cleared" (liberado) e rode com --adsense-review.</p>
  ${review.pending.length ? `<ul>${review.pending.map(reviewItem).join('')}</ul>` : '<p>Nenhum item pendente.</p>'}
  ${review.confirmed.length ? `<h3>Confirmados (viraram veto)</h3><ul>${review.confirmed.map(reviewItem).join('')}</ul>` : ''}
  ${review.cleared.length ? `<details><summary>${review.cleared.length} liberado(s)</summary><ul>${review.cleared.map(reviewItem).join('')}</ul></details>` : ''}
</section>`;

  const criteriaRows = criteria.map((criterion, index) => `<tr><td>${index + 1}</td><td>${link ? `<a href="${link(criterion.id)}">${escape(criterion.name)}</a>` : `<a href="#adsense-${criterion.id}">${escape(criterion.name)}</a>`}<p class="muted">${CRITERION_LABEL[criterion.status]}</p></td><td class="num">${criterion.weight}</td><td class="num">${criterion.score === null ? '–' : criterion.score}</td><td class="num">${criterion.lost ? `−${criterion.lost}` : criterion.score === null ? 'redistribuído' : '0'}</td></tr>`).join('');
  const criteriaSection = `<section class="${panel}"><h2>Nota ponderada: 9 critérios</h2><p class="muted">"Perdeu" é quanto o critério tirou dos 100 pontos. Critério não medido sai da conta e o peso vai para os outros, com a nota provisória e teto de ${adsense.provisionalCap}.</p><div class="table-wrap"><table><thead><tr><th>#</th><th>Critério</th><th class="num">Peso</th><th class="num">Nota</th><th class="num">Perdeu</th></tr></thead><tbody>${criteriaRows}</tbody></table></div></section>`;

  const details = link ? '' : criteria.map((criterion) => `<section class="${panel}" id="adsense-${criterion.id}"><h2>${escape(criterion.name)} <span class="muted">(peso ${criterion.weight}, nota ${criterion.score ?? '–'})</span></h2>${renderCriterionChecks(criterion, escape)}</section>`).join('');

  const alertSection = alerts.length ? `<section class="${panel}"><h2>Alertas (não vetam)</h2><ul>${alerts.map((alert) => `<li><span class="pill ${ALERT_TONE[alert.level]}">${escape(alert.title)}</span> ${escape(alert.details)}${alert.recommendation && alert.level !== 'ok' ? `<br><span>${escape(alert.recommendation)}</span>` : ''}${list(escape, 'página(s)', alert.pages)}</li>`).join('')}</ul></section>` : '';
  const notes = adsense.notes?.length ? `<section class="${panel}"><h2>Observações da avaliação AdSense</h2><ul>${adsense.notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul></section>` : '';
  return head + vetoSection + reviewSection + criteriaSection + details + alertSection + notes;
}

export function renderCriterionChecks(criterion, escape) {
  const rows = criterion.checks.map((item) => {
    const [tone, label] = checkStatus(item);
    return `<tr><td><span class="pill ${tone}">${label}</span></td><td><strong>${escape(item.title)}</strong>${item.details ? `<p class="muted">${escape(item.details)}</p>` : ''}${item.score !== null && item.score < 1 && item.recommendation ? `<p>${escape(item.recommendation)}</p>` : ''}${list(escape, 'página(s)', item.pages, 50)}${list(escape, 'ocorrência(s)', item.items, 60)}</td><td class="num">${item.score === null ? '–' : Math.round(item.score * 100)}</td><td class="num">${item.weight}</td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Status</th><th>Verificação</th><th class="num">Nota</th><th class="num">Peso</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
