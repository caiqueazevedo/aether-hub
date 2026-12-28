import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderAdsense, verdictTone } from '../adsense/render.js';

const IMPACT_LABEL = { critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' };
const EFFORT_LABEL = { low: 'Baixo', medium: 'Médio', high: 'Alto' };

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const tone = (score) => (score === null ? 'none' : score >= 90 ? 'good' : score >= 60 ? 'fair' : 'poor');

const shown = (score) => (score === null ? '–' : Math.round(score));

function gauge(score, size = 132) {
  const radius = size / 2 - 10;
  const circumference = 2 * Math.PI * radius;
  const offset = score === null ? circumference : circumference * (1 - score / 100);
  return `<svg class="gauge ${tone(score)}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Nota ${shown(score)} de 100">
  <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" class="track"/>
  <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" class="value" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
  <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle">${shown(score)}</text>
</svg>`;
}

function checkRow(item) {
  const status = item.score === null ? 'skip' : item.score >= 1 ? 'pass' : item.score >= 0.5 ? 'warn' : 'fail';
  const label = { skip: 'Não avaliado', pass: 'OK', warn: 'Atenção', fail: 'Falhou' }[status];
  const pages = item.pages?.length ? `<details><summary>${item.pages.length} página(s)</summary><ul>${item.pages.slice(0, 30).map((url) => `<li>${escape(url)}</li>`).join('')}</ul></details>` : '';
  const items = item.items?.length ? `<details><summary>${item.items.length} item(ns)</summary><ul>${item.items.slice(0, 50).map((entry) => `<li>${escape(typeof entry === 'string' ? entry : JSON.stringify(entry))}</li>`).join('')}</ul></details>` : '';
  return `<tr class="${status}">
  <td><span class="pill ${status}">${label}</span></td>
  <td><strong>${escape(item.title)}</strong>${item.details ? `<p>${escape(item.details)}</p>` : ''}${item.score !== null && item.score < 1 && item.recommendation ? `<p class="rec">${escape(item.recommendation)}</p>` : ''}${pages}${items}</td>
  <td>${item.score === null ? '–' : Math.round(item.score * 100)}</td>
  <td>${item.score !== null && item.score < 1 ? IMPACT_LABEL[item.impact] : ''}</td>
  <td class="muted">${escape(item.source ?? '')}</td>
</tr>`;
}

export function renderHtml(report) {
  const date = new Date(report.finishedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const top = report.improvements.slice(0, 25);
  const adsenseCard = report.adsense ? `<a class="card" href="#adsense">${gauge(report.adsense.verdict.score, 84)}<span>AdSense${report.adsense.verdict.provisional ? ' (provisória)' : ''}<br><span class="pill ${verdictTone(report.adsense.verdict)}">${escape(report.adsense.verdict.blocked ? 'bloqueado' : report.adsense.verdict.status.replace(/-/g, ' '))}</span></span></a>` : '';
  const cards = adsenseCard + report.categories.map((category) => `<a class="card" href="#${category.id}">${gauge(category.score, 84)}<span>${escape(category.name)}</span></a>`).join('');
  const adsense = report.adsense ? renderAdsense(report.adsense, { escape, panel: '' }) : '';
  const improvementRows = top.map((item, index) => `<tr>
  <td>${index + 1}</td>
  <td><strong>${escape(item.title)}</strong><p class="rec">${escape(item.recommendation ?? '')}</p></td>
  <td>${escape(item.categoryName)}</td>
  <td><span class="pill impact-${item.impact}">${IMPACT_LABEL[item.impact]}</span></td>
  <td>${EFFORT_LABEL[item.effort]}</td>
  <td>+${item.overallGain.toFixed(1)}</td>
</tr>`).join('');
  const sections = report.categories.map((category) => `<section id="${category.id}">
  <header>${gauge(category.score, 64)}<h2>${escape(category.name)}</h2></header>
  <table><thead><tr><th>Status</th><th>Verificação</th><th>Nota</th><th>Impacto</th><th>Fonte</th></tr></thead>
  <tbody>${[...category.checks].sort((a, b) => (a.score ?? 2) - (b.score ?? 2)).map(checkRow).join('')}</tbody></table>
</section>`).join('');
  const notes = report.notes.length ? `<section class="notes"><h2>Observações da execução</h2><ul>${report.notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul></section>` : '';
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Auditoria de ${escape(report.url)}</title>
<style>
:root{--bg:#f6f7f9;--panel:#fff;--text:#1d2129;--muted:#6b7280;--line:#e5e7eb;--good:#0f9d58;--fair:#e8a100;--poor:#d93025;--none:#9ca3af}
@media (prefers-color-scheme:dark){:root{--bg:#111318;--panel:#1a1d24;--text:#e8eaed;--muted:#9aa0a6;--line:#2c313a}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text)}
main{max-width:1180px;margin:0 auto;padding:32px 20px 80px}
.hero{display:flex;gap:28px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:24px}
.hero h1{margin:0 0 6px;font-size:22px}.muted,.hero p{color:var(--muted);margin:2px 0}
.grade{font-size:15px;font-weight:600}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px;margin:20px 0}
.card{display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px;background:var(--panel);border:1px solid var(--line);border-radius:12px;color:inherit;text-decoration:none;text-align:center}
.card:hover{border-color:var(--muted)}
section{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:20px;margin-top:20px;overflow-x:auto}
section header{display:flex;align-items:center;gap:14px}section h2{margin:0;font-size:19px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;padding:10px 8px;border-top:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}td p{margin:4px 0 0;color:var(--muted)}td p.rec{color:var(--text)}
details{margin-top:6px;color:var(--muted)}details ul{margin:6px 0;padding-left:18px;word-break:break-all;font-size:13px}
.pill{display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;white-space:nowrap;background:var(--line)}
.pill.pass{background:color-mix(in srgb,var(--good) 18%,transparent);color:var(--good)}.pill.warn{background:color-mix(in srgb,var(--fair) 20%,transparent);color:var(--fair)}
.pill.fail,.impact-critical{background:color-mix(in srgb,var(--poor) 18%,transparent);color:var(--poor)}.impact-high{background:color-mix(in srgb,var(--fair) 22%,transparent);color:var(--fair)}
tr.skip{opacity:.6}.num{text-align:right}.pill.skip{color:var(--muted)}code{font-size:12px;color:var(--muted)}
.gauge .track{fill:none;stroke:var(--line);stroke-width:9}.gauge .value{fill:none;stroke-width:9;stroke-linecap:round}
.gauge.good .value{stroke:var(--good)}.gauge.fair .value{stroke:var(--fair)}.gauge.poor .value{stroke:var(--poor)}.gauge.none .value{stroke:var(--none)}
.gauge text{fill:var(--text);font-weight:700;font-size:26px}.card .gauge text{font-size:20px}section header .gauge text{font-size:17px}
</style>
</head>
<body>
<main>
<div class="hero">
  ${gauge(report.overall.score)}
  <div>
    <h1>Auditoria de ${escape(report.url)}</h1>
    <p class="grade">Nota geral ${shown(report.overall.score)}/100 · conceito ${report.overall.grade}</p>
    <p>${report.pagesAudited.length} página(s) analisada(s) · modo ${report.mode === 'browser' ? 'navegador' : 'estático'} · ${escape(date)}</p>
  </div>
</div>
<div class="cards">${cards}</div>
<section>
  <h2>Principais melhorias</h2>
  <p class="muted">Ordenadas pelo ganho na nota geral, ponderado pelo impacto e dividido pelo esforço.</p>
  <table><thead><tr><th>#</th><th>O que fazer</th><th>Categoria</th><th>Impacto</th><th>Esforço</th><th>Ganho</th></tr></thead><tbody>${improvementRows || '<tr><td colspan="6">Nada a melhorar.</td></tr>'}</tbody></table>
</section>
${adsense}
${sections}
<section><h2>Páginas analisadas</h2><ul>${report.pagesAudited.map((page) => `<li>${escape(page.finalUrl)} <span class="muted">(${page.status})</span></li>`).join('')}</ul></section>
${notes}
</main>
</body>
</html>`;
}

export async function writeHtmlReport(report) {
  const file = path.join(report.outputDir, 'report.html');
  await writeFile(file, renderHtml(report));
  return file;
}
