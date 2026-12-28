import { AUDITS } from '../../audits/index.js';
import { escapeHtml, formatDate, gauge, layout, tone, shown } from '../ui.js';

export function homePage({ reports, jobs, token, error = null, values = {} }) {
  const running = jobs.filter((job) => job.status === 'running');
  const categories = AUDITS.map((audit) => `<label><input type="checkbox" name="categories" value="${audit.id}" checked> ${escapeHtml(audit.name)}</label>`).join('');
  const rows = reports.map((report) => `<tr>
  <td>${gauge(report.score, 44)}</td>
  <td><a href="/relatorios/${encodeURIComponent(report.id)}">${escapeHtml(report.url)}</a><p class="muted">${report.pages} página(s) · modo ${report.mode === 'browser' ? 'navegador' : 'estático'}</p></td>
  <td><span class="pill ${tone(report.score)}">${shown(report.score)} · ${escapeHtml(report.grade)}</span></td>
  <td class="muted">${formatDate(report.finishedAt)}</td>
</tr>`).join('');
  const jobRows = running.map((job) => `<li><a href="/auditorias/${job.id}">${escapeHtml(job.url ?? 'Auditoria')}</a> <span class="muted">em andamento desde ${formatDate(job.startedAt)}</span></li>`).join('');
  const body = `
<h1>Auditorias</h1>
<p class="muted">Rode uma auditoria e veja a nota de cada categoria, o que pesou e o que falta para chegar a 100.</p>
${running.length ? `<section class="panel"><h2>Em andamento</h2><ul>${jobRows}</ul></section>` : ''}
<section class="panel">
<h2>Nova auditoria</h2>
${error ? `<p class="pill fail">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/auditorias">
<input type="hidden" name="token" value="${token}">
<div class="row">
  <label>Endereço do site<input type="url" name="url" placeholder="http://localhost:3000" value="${escapeHtml(values.url ?? '')}"></label>
  <label>Comando para subir o site (opcional)<input type="text" name="start" placeholder="npm run dev" value="${escapeHtml(values.start ?? '')}"></label>
  <label>Pasta do projeto (opcional)<input type="text" name="cwd" placeholder="C:\\projetos\\meu-site" value="${escapeHtml(values.cwd ?? '')}"></label>
  <label>Arquivo de configuração (opcional)<input type="text" name="config" placeholder="site-audit.config.json" value="${escapeHtml(values.config ?? '')}"></label>
  <label>Máximo de páginas<input type="number" name="maxPages" min="1" max="500" value="${escapeHtml(values.maxPages ?? '20')}"></label>
  <label>Telas da responsividade<select name="responsive">
    <option value="full">Todas (53 telas)</option>
    <option value="quick">Principais (14 telas)</option>
    <option value="off">Não medir</option>
  </select></label>
  <label>Chrome a usar (opcional)<input type="text" name="chromePath" placeholder="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" value="${escapeHtml(values.chromePath ?? '')}"></label>
</div>
<fieldset><legend class="muted">Ferramentas</legend>
  <label><input type="checkbox" name="browser" checked> Navegador</label>
  <label><input type="checkbox" name="lighthouse" checked> Lighthouse</label>
  <label><input type="checkbox" name="ai" checked> IA em Texto e Usabilidade</label>
</fieldset>
<fieldset><legend class="muted">Categorias</legend>${categories}</fieldset>
<fieldset><legend class="muted">Prontidão para o AdSense</legend>
  <label><input type="checkbox" name="adsense"${values.adsense === 'on' ? ' checked' : ''}> Avaliar requisitos do AdSense (vetos, 9 critérios e veredito)</label>
  <label>Fase<select name="adsensePhase">
    <option value="1">Fase 1</option>
    <option value="2">Fase 2</option>
    <option value="3">Fase 3 (com smoke test)</option>
  </select></label>
  <label>Export do Search Console (opcional)<input type="text" name="searchConsole" placeholder="C:\\exports\\search-console" value="${escapeHtml(values.searchConsole ?? '')}"></label>
  <label>Decisões da revisão humana (opcional)<input type="text" name="adsenseReview" placeholder="adsense-review.json" value="${escapeHtml(values.adsenseReview ?? '')}"></label>
</fieldset>
<button type="submit">Auditar</button>
</form>
</section>
<section class="panel">
<h2>Relatórios</h2>
${reports.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Site</th><th>Nota</th><th>Quando</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">Nenhum relatório ainda.</p>'}
</section>`;
  return layout({ title: 'Auditorias', body, current: '/' });
}

export function jobPage(job) {
  const running = job.status === 'running';
  const body = `
<h1>${running ? 'Auditando' : job.status === 'done' ? 'Auditoria concluída' : 'A auditoria falhou'}</h1>
<p class="muted">${escapeHtml(job.url ?? '')} · começou ${formatDate(job.startedAt)}</p>
${job.status === 'done' ? `<p><a href="/relatorios/${encodeURIComponent(job.reportId)}">Ver o relatório</a></p>` : ''}
${job.status === 'error' ? `<p class="pill fail">${escapeHtml(job.error)}</p>` : ''}
${running ? '<p class="muted">Esta página atualiza sozinha a cada 3 segundos.</p>' : ''}
<section class="panel"><h2>Andamento</h2><pre class="log">${escapeHtml(job.log.join('\n') || 'Preparando…')}</pre></section>`;
  return layout({ title: running ? 'Auditando' : 'Auditoria', body, refresh: running ? '3' : job.status === 'done' ? `2;url=/relatorios/${encodeURIComponent(job.reportId)}` : null });
}
