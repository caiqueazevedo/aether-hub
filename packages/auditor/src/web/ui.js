import { escapeHtml } from './markdown.js';

export { escapeHtml };

export const IMPACT_LABEL = { critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' };
export const EFFORT_LABEL = { low: 'Baixo', medium: 'Médio', high: 'Alto' };
export const SOURCE_LABEL = { heuristic: 'heurística', lighthouse: 'Lighthouse', axe: 'axe-core', playwright: 'navegador', ai: 'IA', skipped: 'não avaliado', 'npm-audit': 'npm audit' };

export const tone = (score) => (score === null || score === undefined ? 'none' : score >= 90 ? 'good' : score >= 60 ? 'fair' : 'poor');
export const shown = (score) => (score === null || score === undefined ? '–' : Math.round(score));
export const points = (value) => (Math.round((value ?? 0) * 10) / 10).toLocaleString('pt-BR');

export function checkStatus(item) {
  if (item.score === null) return { key: 'skip', label: 'Não avaliado' };
  if (item.score >= 1) return { key: 'pass', label: 'OK' };
  if (item.score >= 0.5) return { key: 'warn', label: 'Atenção' };
  return { key: 'fail', label: 'Falhou' };
}

export function gauge(score, size = 120) {
  const radius = size / 2 - 9;
  const circumference = 2 * Math.PI * radius;
  const offset = score === null || score === undefined ? circumference : circumference * (1 - score / 100);
  return `<svg class="gauge ${tone(score)}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Nota ${shown(score)} de 100"><circle cx="${size / 2}" cy="${size / 2}" r="${radius}" class="track"/><circle cx="${size / 2}" cy="${size / 2}" r="${radius}" class="value" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" transform="rotate(-90 ${size / 2} ${size / 2})"/><text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" style="font-size:${Math.round(size / 4.6)}px">${shown(score)}</text></svg>`;
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: value.length > 10 ? 'short' : undefined });
}

const CSS = `
:root{--bg:#f5f6f8;--panel:#fff;--text:#1c2027;--muted:#667085;--line:#e4e7ec;--accent:#3b5bdb;--good:#0f9d58;--fair:#d98e00;--poor:#d93025;--none:#98a2b3}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--panel:#181b21;--text:#e6e8eb;--muted:#98a2b3;--line:#2a2f37;--accent:#7c95ff}}
*{box-sizing:border-box}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);overflow-wrap:anywhere}
a{color:var(--accent)}
.top{background:var(--panel);border-bottom:1px solid var(--line)}
.top nav{max-width:1120px;margin:0 auto;padding:12px 20px;display:flex;flex-wrap:wrap;gap:6px 20px;align-items:center}
.top .brand{font-weight:700;color:var(--text);text-decoration:none;margin-right:auto}
.top nav a:not(.brand){color:var(--muted);text-decoration:none}.top nav a[aria-current]{color:var(--text);font-weight:600}
main{max-width:1120px;margin:0 auto;padding:28px 20px 72px}
h1{font-size:clamp(1.5rem,1.2rem + 1.2vw,2rem);line-height:1.25;margin:0 0 8px}
h2{font-size:1.25rem;margin:0 0 10px}
.muted{color:var(--muted)}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:20px;margin-top:18px}
.hero{display:flex;flex-wrap:wrap;gap:20px;align-items:center}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,180px),1fr));gap:12px}
.card{display:flex;gap:12px;align-items:center;padding:12px;background:var(--panel);border:1px solid var(--line);border-radius:12px;color:inherit;text-decoration:none;min-width:0}
.card:hover{border-color:var(--muted)}.card small{display:block;color:var(--muted)}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px 8px;border-top:1px solid var(--line);vertical-align:top}
th{font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
td p{margin:4px 0 0}.num{text-align:right;white-space:nowrap}
.pill{display:inline-block;padding:2px 9px;border-radius:99px;font-size:.75rem;font-weight:600;white-space:nowrap;background:var(--line)}
.pill.pass,.pill.good{background:color-mix(in srgb,var(--good) 18%,transparent);color:var(--good)}
.pill.warn,.pill.fair{background:color-mix(in srgb,var(--fair) 20%,transparent);color:var(--fair)}
.pill.fail,.pill.poor{background:color-mix(in srgb,var(--poor) 18%,transparent);color:var(--poor)}
.missing{border-left:4px solid var(--fair)}
.missing li{margin:6px 0}
details{margin-top:6px}summary{cursor:pointer;color:var(--muted)}details ul{margin:6px 0;padding-left:18px;font-size:.875rem}
form .row{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:12px}
label{display:block;font-size:.875rem;color:var(--muted)}
input[type=text],input[type=url],input[type=number],select{width:100%;padding:8px 10px;margin-top:4px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font:inherit}
fieldset{border:1px solid var(--line);border-radius:8px;margin:12px 0 0;padding:10px 12px}fieldset label{display:inline-flex;gap:6px;margin:4px 14px 4px 0;color:var(--text)}
button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
pre{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto;font-size:.875rem;white-space:pre-wrap}
.log{max-height:60vh;overflow:auto}
.matrix td,.matrix th{text-align:center;padding:6px}.matrix td:first-child,.matrix th:first-child{text-align:left}
.ok{color:var(--good);font-weight:700}.ko{color:var(--poor);font-weight:700}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,160px),1fr));gap:10px}.shots a{font-size:.75rem;color:var(--muted);text-decoration:none}.shots img{width:100%;height:120px;object-fit:cover;object-position:top;border:1px solid var(--line);border-radius:6px;display:block}
article{max-width:720px}article h2{margin-top:32px}article pre{white-space:pre}article blockquote{margin:16px 0;padding:4px 16px;border-left:4px solid var(--line);color:var(--muted)}
.gauge .track{fill:none;stroke:var(--line);stroke-width:8}.gauge .value{fill:none;stroke-width:8;stroke-linecap:round}
.gauge.good .value{stroke:var(--good)}.gauge.fair .value{stroke:var(--fair)}.gauge.poor .value{stroke:var(--poor)}.gauge.none .value{stroke:var(--none)}
.gauge text{fill:var(--text);font-weight:700}
.bar{height:8px;border-radius:99px;background:var(--line);overflow:hidden;min-width:80px}.bar span{display:block;height:100%;background:var(--poor)}
`;

const NAV = [
  ['/', 'Auditorias'],
  ['/blog', 'Blog'],
  ['/sobre', 'Sobre']
];

export function layout({ title, body, current = '/', refresh = null, description = '' }) {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${current === href ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · auditor</title>
${description ? `<meta name="description" content="${escapeHtml(description)}">` : ''}
${refresh ? `<meta http-equiv="refresh" content="${escapeHtml(refresh)}">` : ''}
<style>${CSS}</style>
</head>
<body>
<header class="top"><nav aria-label="Principal"><a class="brand" href="/">auditor</a>${nav}</nav></header>
<main>${body}</main>
</body>
</html>`;
}
