import { escapeHtml, formatDate, gauge, layout, points, shown, tone, IMPACT_LABEL, EFFORT_LABEL, SOURCE_LABEL, checkStatus } from '../ui.js';
import { fileUrl } from '../reports.js';
import { DEVICE_CLASSES } from '../../responsive/scenarios.js';
import { renderAdsense, verdictTone } from '../../adsense/render.js';

const reportLink = (report, suffix = '') => `/relatorios/${encodeURIComponent(report.id)}${suffix}`;

function overallLosses(report) {
  return report.categories
    .filter((category) => category.score !== null)
    .map((category) => ({ category, lost: Math.round((100 - category.score) * (category.share ?? 0)) / 100 }))
    .filter((item) => item.lost > 0)
    .sort((a, b) => b.lost - a.lost);
}

function bar(value, max) {
  const width = max ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return `<div class="bar" aria-hidden="true"><span style="width:${width}%"></span></div>`;
}

export function reportPage(report) {
  const losses = overallLosses(report);
  const maxLoss = losses[0]?.lost ?? 0;
  const skippedCategories = report.categories.filter((category) => category.score === null);
  const cards = report.categories.map((category) => `<a class="card" href="${reportLink(report, `/${category.id}`)}">${gauge(category.score, 64)}<span><strong>${escapeHtml(category.name)}</strong><small>peso ${category.weight ?? '–'} · ${category.score === null ? 'não avaliada' : category.score >= 100 ? 'nota máxima' : `faltam ${100 - category.score} pts`}</small></span></a>`).join('');
  const lossRows = losses.map(({ category, lost }) => `<tr>
  <td><a href="${reportLink(report, `/${category.id}`)}">${escapeHtml(category.name)}</a><p class="muted">nota ${shown(category.score)}, peso ${category.weight} (${points(category.share)}% da nota geral)</p></td>
  <td>${bar(lost, maxLoss)}</td>
  <td class="num">−${points(lost)}</td>
</tr>`).join('');
  const improvements = report.improvements.slice(0, 15).map((item, index) => `<tr>
  <td>${index + 1}</td>
  <td><strong>${escapeHtml(item.title)}</strong>${item.recommendation ? `<p>${escapeHtml(item.recommendation)}</p>` : ''}</td>
  <td><a href="${reportLink(report, `/${item.category}#${encodeURIComponent(item.id)}`)}">${escapeHtml(item.categoryName)}</a></td>
  <td><span class="pill">${IMPACT_LABEL[item.impact]}</span></td>
  <td>${EFFORT_LABEL[item.effort]}</td>
  <td class="num">+${points(item.overallGain)}</td>
</tr>`).join('');
  const body = `
<section class="hero">
  ${gauge(report.overall.score, 128)}
  <div>
    <h1>${escapeHtml(report.url)}</h1>
    <p><span class="pill ${tone(report.overall.score)}">Nota geral ${shown(report.overall.score)}/100 · conceito ${escapeHtml(report.overall.grade)}</span></p>
    <p class="muted">${report.pagesAudited.length} página(s) · modo ${report.mode === 'browser' ? 'navegador' : 'estático'} · ${formatDate(report.finishedAt)} · <a href="${reportLink(report, '/arquivos/report.html')}">relatório em arquivo</a> · <a href="${reportLink(report, '/arquivos/report.json')}">JSON</a></p>
  </div>
</section>
<section class="panel missing">
  <h2>O que faltou para 100</h2>
  ${report.overall.score === null ? '<p>Nenhuma categoria pôde ser avaliada.</p>' : report.overall.score >= 100 ? '<p>Nada: todas as categorias avaliadas tiraram 100.</p>' : `<p>A nota geral é a média das categorias ponderada pelos pesos. Cada linha mostra quantos pontos da nota geral a categoria deixou de somar. Abra a categoria para ver cada verificação.</p>
  <div class="table-wrap"><table><thead><tr><th>Categoria</th><th></th><th class="num">Pontos perdidos</th></tr></thead><tbody>${lossRows}</tbody></table></div>`}
  ${skippedCategories.length ? `<p class="muted">Não avaliadas, fora da conta: ${skippedCategories.map((category) => escapeHtml(category.name)).join(', ')}.</p>` : ''}
</section>
${report.adsense ? `<section class="panel"><h2>Prontidão para o AdSense</h2><a class="card" href="${reportLink(report, '/adsense')}">${gauge(report.adsense.verdict.score, 64)}<span><strong>${escapeHtml(report.adsense.verdict.label)}</strong><small>${report.adsense.verdict.provisional ? `nota provisória, teto ${report.adsense.verdict.cap}` : 'nota final'}${report.adsense.review.pending.length ? ` · ${report.adsense.review.pending.length} pendente(s) de revisão humana` : ''} · <span class="pill ${verdictTone(report.adsense.verdict)}">${report.adsense.vetoes.filter((veto) => veto.status === 'fail').length} veto(s)</span></small></span></a></section>` : ''}
<section class="panel"><h2>Categorias</h2><div class="grid">${cards}</div></section>
<section class="panel">
  <h2>O que fazer primeiro</h2>
  <p class="muted">Ordenado pelo ganho na nota geral, multiplicado pelo impacto e dividido pelo esforço. <a href="/sobre#prioridade">Como a prioridade é calculada</a>.</p>
  ${improvements ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>O que fazer</th><th>Categoria</th><th>Impacto</th><th>Esforço</th><th class="num">Ganho</th></tr></thead><tbody>${improvements}</tbody></table></div>` : '<p>Nada a melhorar.</p>'}
</section>
${report.notes?.length ? `<section class="panel"><h2>Observações da execução</h2><ul>${report.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul></section>` : ''}
<section class="panel"><h2>Páginas analisadas</h2><ul>${report.pagesAudited.map((page) => `<li>${escapeHtml(page.finalUrl)} <span class="muted">(${page.status})</span></li>`).join('')}</ul></section>`;
  return layout({ title: `Auditoria de ${report.url}`, body });
}

function checkBlock(item, report) {
  const status = checkStatus(item);
  const list = (title, values, limit) => (values?.length ? `<details><summary>${values.length} ${title}</summary><ul>${values.slice(0, limit).map((value) => `<li>${escapeHtml(typeof value === 'string' ? value : JSON.stringify(value))}</li>`).join('')}</ul></details>` : '');
  return `<tr id="${escapeHtml(item.id)}">
  <td><span class="pill ${status.key}">${status.label}</span></td>
  <td><strong>${escapeHtml(item.title)}</strong>
    ${item.score !== null && item.score < 1 ? `<p><strong>Para chegar a 100:</strong> ${escapeHtml(item.toReach100)}</p>` : item.details ? `<p class="muted">${escapeHtml(item.details)}</p>` : ''}
    ${item.score === null ? `<p class="muted">Fora da conta: ${escapeHtml(item.details || 'não foi possível avaliar.')}</p>` : ''}
    ${list('página(s)', item.pages, 50)}${list('ocorrência(s)', item.items, 60)}
    <p class="muted">Impacto ${IMPACT_LABEL[item.impact] ?? '–'} · esforço ${EFFORT_LABEL[item.effort] ?? '–'} · fonte ${escapeHtml(SOURCE_LABEL[item.source] ?? item.source ?? '')}</p>
  </td>
  <td class="num">${item.score === null ? '–' : Math.round(item.score * 100)}</td>
  <td class="num">${item.score === null ? '–' : `${points(item.weightShare)}%`}</td>
  <td class="num">${item.lost ? `−${points(item.lost)}` : '0'}</td>
</tr>`;
}

function responsiveSection(category, report) {
  const data = category.data;
  if (!data?.scenarios?.length) return '';
  const classCards = Object.entries(data.classes).map(([id, info]) => `<div class="card"><span><strong>${escapeHtml(info.name)}</strong><small>${info.passed} de ${info.scenarios} tela(s) sem problemas · ${info.portrait} retrato, ${info.landscape} paisagem</small></span></div>`).join('');
  const heads = data.checkIds.map((item) => `<th title="${escapeHtml(item.title)}">${escapeHtml(item.title.split(' ').slice(0, 2).join(' '))}</th>`).join('');
  const groups = Object.keys(DEVICE_CLASSES).map((deviceClass) => {
    const rows = data.scenarios.filter((row) => row.deviceClass === deviceClass);
    if (!rows.length) return '';
    return `<tr><th colspan="${data.checkIds.length + 1}">${escapeHtml(DEVICE_CLASSES[deviceClass])}</th></tr>${rows.map((row) => {
      const cells = data.checkIds.map((check) => {
        const statuses = row.pages.map((page) => page.checks?.[check.id]).filter(Boolean);
        if (!statuses.length) return '<td class="muted">–</td>';
        const failed = statuses.filter((value) => value === 'fail').length;
        return failed ? `<td class="ko" title="falhou em ${failed} página(s)">✗${statuses.length > 1 ? ` ${failed}/${statuses.length}` : ''}</td>` : '<td class="ok">✓</td>';
      }).join('');
      const errors = row.pages.filter((page) => page.error).length;
      return `<tr><td>${escapeHtml(row.label)}${errors ? ` <span class="pill fail">${errors} erro(s)</span>` : ''}<p class="muted">${row.viewport.width}×${row.viewport.height} CSS · densidade ${row.dpr}x</p></td>${cells}</tr>`;
    }).join('')}`;
  }).join('');
  const shots = data.scenarios.filter((row) => row.screenshot).map((row) => {
    const url = fileUrl(report, row.screenshot);
    return url ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Captura em ${escapeHtml(row.label)}" loading="lazy">${escapeHtml(row.label)}</a>` : '';
  }).join('');
  return `
<section class="panel"><h2>Por tipo de tela</h2><div class="grid">${classCards}</div></section>
<section class="panel"><h2>Telas × verificações</h2><p class="muted">Cada linha é uma tela simulada; ✓ passou em todas as páginas medidas, ✗ falhou em pelo menos uma. Passe o mouse no título da coluna para ver a verificação inteira.</p>
<div class="table-wrap"><table class="matrix"><thead><tr><th>Tela</th>${heads}</tr></thead><tbody>${groups}</tbody></table></div>
${data.errors?.length ? `<details><summary>${data.errors.length} carregamento(s) com erro</summary><ul>${data.errors.slice(0, 50).map((error) => `<li>${escapeHtml(error)}</li>`).join('')}</ul></details>` : ''}
</section>
${shots ? `<section class="panel"><h2>Capturas da primeira página</h2><div class="shots">${shots}</div></section>` : ''}`;
}

export function categoryPage(report, category) {
  const checks = [...category.checks].sort((a, b) => (b.lost ?? 0) - (a.lost ?? 0) || (a.score ?? 2) - (b.score ?? 2));
  const losing = category.missing?.checks ?? [];
  const missing = category.score === null
    ? `<p>Nenhuma verificação desta categoria pôde ser feita nesta execução, por isso ela ficou fora da nota geral.</p>`
    : category.score >= 100
      ? '<p>Nada: todas as verificações avaliadas passaram.</p>'
      : `<p>Faltaram <strong>${100 - category.score} pontos</strong>. A nota da categoria é a média das verificações ponderada pelo peso de cada uma; estas são as que tiraram pontos:</p>
<ol>${losing.map((item) => `<li><a href="#${encodeURIComponent(item.id)}">${escapeHtml(item.title)}</a>: −${points(item.lost)} na categoria (−${points(item.lostOverall)} na nota geral)</li>`).join('')}</ol>`;
  const body = `
<p><a href="${reportLink(report)}">← ${escapeHtml(report.url)}</a></p>
<section class="hero">
  ${gauge(category.score, 112)}
  <div>
    <h1>${escapeHtml(category.name)}</h1>
    <p class="muted">Peso ${category.weight ?? '–'} na nota geral (${points(category.share)}% dela nesta execução) · ${category.checks.length} verificações${category.missing?.skipped ? `, ${category.missing.skipped} fora da conta` : ''}</p>
  </div>
</section>
<section class="panel missing"><h2>O que faltou para 100</h2>${missing}</section>
${category.id === 'responsive' ? responsiveSection(category, report) : ''}
<section class="panel">
  <h2>Todas as verificações</h2>
  <p class="muted">"Peso" é a parte da nota da categoria que a verificação representa. <a href="/sobre">Como as notas são calculadas</a>.</p>
  <div class="table-wrap"><table><thead><tr><th>Status</th><th>Verificação</th><th class="num">Nota</th><th class="num">Peso</th><th class="num">Perdeu</th></tr></thead><tbody>${checks.map((item) => checkBlock(item, report)).join('')}</tbody></table></div>
</section>
<nav class="panel" aria-label="Categorias"><div class="grid">${report.categories.map((item) => `<a class="card" href="${reportLink(report, `/${item.id}`)}"${item.id === category.id ? ' aria-current="page"' : ''}>${gauge(item.score, 44)}<span>${escapeHtml(item.name)}</span></a>`).join('')}</div></nav>`;
  return layout({ title: `${category.name} · ${report.url}`, body });
}

export function adsensePage(report) {
  const body = `
<p><a href="${reportLink(report)}">← ${escapeHtml(report.url)}</a></p>
${renderAdsense(report.adsense, { escape: escapeHtml, panel: 'panel' })}
<p class="muted"><a href="/sobre#adsense">Como a prontidão para o AdSense é calculada</a></p>`;
  return layout({ title: `AdSense · ${report.url}`, body });
}
