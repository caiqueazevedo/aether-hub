import { check, ratioScore, pagesWhere } from '../core/check.js';
import { mapLimit, request } from '../core/http.js';

const SENSITIVE_PATHS = [
  { path: '/.env', looksReal: (body) => /^[A-Z0-9_]+\s*=/m.test(body) },
  { path: '/.git/HEAD', looksReal: (body) => /^ref: refs\//.test(body.trim()) },
  { path: '/.git/config', looksReal: (body) => /\[core\]/.test(body) },
  { path: '/.DS_Store', looksReal: (body) => body.includes('Bud1') },
  { path: '/.npmrc', looksReal: (body) => /_authToken|registry=/.test(body) },
  { path: '/package.json', looksReal: (body) => /"dependencies"\s*:/.test(body) },
  { path: '/docker-compose.yml', looksReal: (body) => /services:/.test(body) },
  { path: '/backup.zip', looksReal: (body) => body.startsWith('PK') },
  { path: '/db.sqlite', looksReal: (body) => body.startsWith('SQLite format') },
  { path: '/server-status', looksReal: (body) => /Apache Server Status/i.test(body) },
  { path: '/phpinfo.php', looksReal: (body) => /phpinfo\(\)|PHP Version/i.test(body) }
];

export default {
  id: 'security',
  name: 'Segurança',
  async run({ pages, origin, config, isLocal }) {
    const checks = [];
    const main = pages[0];
    const headers = main.headers;
    const https = origin.startsWith('https:');

    const csp = headers['content-security-policy'] || '';
    checks.push(check({ id: 'sec-csp', title: 'Content-Security-Policy definida', weight: 4, score: csp ? (/unsafe-inline|unsafe-eval|\*/.test(csp) ? 0.5 : 1) : 0, impact: 'high', effort: 'high', details: csp ? `CSP presente${/unsafe-inline|unsafe-eval|\*/.test(csp) ? ', mas com unsafe-inline, unsafe-eval ou curinga' : ''}.` : 'Sem cabeçalho Content-Security-Policy.', recommendation: 'Defina uma CSP restritiva (default-src \'self\') e libere só as origens necessárias. Comece em modo Report-Only.' }));
    checks.push(check({ id: 'sec-nosniff', title: 'X-Content-Type-Options: nosniff', weight: 2, score: /nosniff/i.test(headers['x-content-type-options'] || '') ? 1 : 0, impact: 'medium', effort: 'low', details: headers['x-content-type-options'] ? '' : 'Cabeçalho ausente.', recommendation: 'Envie X-Content-Type-Options: nosniff em todas as respostas.' }));
    const frameProtected = /deny|sameorigin/i.test(headers['x-frame-options'] || '') || /frame-ancestors/i.test(csp);
    checks.push(check({ id: 'sec-framing', title: 'Proteção contra clickjacking', weight: 3, score: frameProtected ? 1 : 0, impact: 'medium', effort: 'low', details: frameProtected ? '' : 'Sem X-Frame-Options nem frame-ancestors na CSP.', recommendation: 'Envie X-Frame-Options: DENY ou CSP frame-ancestors \'self\'.' }));
    checks.push(check({ id: 'sec-referrer', title: 'Referrer-Policy definida', weight: 1, score: headers['referrer-policy'] ? 1 : 0, impact: 'low', effort: 'low', recommendation: 'Envie Referrer-Policy: strict-origin-when-cross-origin.' }));
    checks.push(check({ id: 'sec-permissions', title: 'Permissions-Policy definida', weight: 1, score: headers['permissions-policy'] ? 1 : 0, impact: 'low', effort: 'low', recommendation: 'Envie Permissions-Policy desligando recursos que o site não usa (camera=(), microphone=(), geolocation=()).' }));
    if (https) {
      const hsts = headers['strict-transport-security'] || '';
      const maxAge = Number(/max-age=(\d+)/i.exec(hsts)?.[1] ?? 0);
      checks.push(check({ id: 'sec-hsts', title: 'HSTS ativo', weight: 3, score: maxAge >= 15552000 ? 1 : maxAge > 0 ? 0.5 : 0, impact: 'high', effort: 'low', details: hsts ? `max-age=${maxAge}` : 'Sem Strict-Transport-Security.', recommendation: 'Envie Strict-Transport-Security: max-age=31536000; includeSubDomains.' }));
    } else if (!isLocal) {
      checks.push(check({ id: 'sec-https', title: 'Site servido por HTTPS', weight: 5, score: 0, impact: 'critical', effort: 'medium', details: 'O site não usa HTTPS.', recommendation: 'Sirva o site só por HTTPS e redirecione HTTP para HTTPS.' }));
    }

    const leaks = [];
    if (headers['x-powered-by']) leaks.push(`X-Powered-By: ${headers['x-powered-by']}`);
    if (/\d/.test(headers.server || '')) leaks.push(`Server: ${headers.server}`);
    checks.push(check({ id: 'sec-info-leak', title: 'Servidor não expõe tecnologia e versão', weight: 1, score: leaks.length ? 0 : 1, impact: 'low', effort: 'low', details: leaks.join('; '), recommendation: 'Remova X-Powered-By e a versão do cabeçalho Server.' }));

    const firstParty = new Map();
    for (const page of pages) for (const cookie of page.cookies ?? []) if (!cookie.thirdParty) firstParty.set(cookie.name, cookie);
    const cookies = [...firstParty.values()];
    if (cookies.length) {
      const weak = cookies.filter((cookie) => (!cookie.secure && https) || !cookie.sameSite || cookie.sameSite === 'None' && !cookie.secure);
      const sessionLike = cookies.filter((cookie) => /sess|auth|token|sid|jwt/i.test(cookie.name) && !cookie.httpOnly);
      checks.push(check({ id: 'sec-cookie-flags', title: 'Cookies com Secure e SameSite', weight: 2, score: ratioScore(weak.length, cookies.length), impact: 'medium', effort: 'low', items: weak.map((cookie) => cookie.name), details: weak.length ? `Cookies sem flags: ${weak.map((cookie) => cookie.name).join(', ')}` : '', recommendation: 'Marque cookies com Secure e SameSite=Lax ou Strict.' }));
      checks.push(check({ id: 'sec-cookie-httponly', title: 'Cookies de sessão com HttpOnly', weight: 3, score: sessionLike.length ? 0 : 1, impact: 'high', effort: 'low', items: sessionLike.map((cookie) => cookie.name), details: sessionLike.length ? `Cookies de sessão legíveis por JavaScript: ${sessionLike.map((cookie) => cookie.name).join(', ')}` : '', recommendation: 'Marque cookies de sessão e autenticação com HttpOnly.' }));
    }

    if (https) {
      const mixed = pagesWhere(pages, (page) => (page.requests ?? []).some((req) => req.url.startsWith('http:')));
      checks.push(check({ id: 'sec-mixed-content', title: 'Sem conteúdo misto (HTTP em página HTTPS)', weight: 3, score: ratioScore(mixed.length, pages.length), impact: 'high', effort: 'low', pages: mixed, recommendation: 'Carregue todos os recursos por HTTPS.' }));
    }

    const insecureForms = pagesWhere(pages, (page) => page.dom.forms.some((form) => form.action?.startsWith('http:') && !isLocal));
    checks.push(check({ id: 'sec-form-action', title: 'Formulários enviam por HTTPS', weight: 3, score: ratioScore(insecureForms.length, pages.length), impact: 'high', effort: 'low', pages: insecureForms, recommendation: 'Aponte o action dos formulários para URLs HTTPS.' }));
    const passwordGet = pagesWhere(pages, (page) => page.dom.forms.some((form) => form.hasPassword && form.method === 'get'));
    if (passwordGet.length) checks.push(check({ id: 'sec-password-get', title: 'Senha não vai na URL (form GET)', weight: 4, score: 0, impact: 'critical', effort: 'low', pages: passwordGet, recommendation: 'Use method="post" em formulários com senha.' }));

    const blankWithoutNoopener = pagesWhere(pages, (page) => page.dom.links.some((link) => link.target === '_blank' && !link.internal && !/noopener|noreferrer/i.test(link.rel)));
    checks.push(check({ id: 'sec-noopener', title: 'Links externos target=_blank com rel="noopener"', weight: 1, score: ratioScore(blankWithoutNoopener.length, pages.length), impact: 'low', effort: 'low', pages: blankWithoutNoopener, recommendation: 'Adicione rel="noopener noreferrer" em links externos que abrem nova aba.' }));

    const fallback = await request(new URL(`/__site-audit-${Date.now()}.txt`, origin).href, { timeoutMs: config.links.timeoutMs });
    const exposed = (await mapLimit(SENSITIVE_PATHS, 4, async (entry) => {
      const response = await request(new URL(entry.path, origin).href, { timeoutMs: config.links.timeoutMs });
      const sameAsFallback = fallback.status === 200 && response.body === fallback.body;
      return response.status === 200 && !sameAsFallback && entry.looksReal(response.body) ? entry.path : null;
    })).filter(Boolean);
    checks.push(check({ id: 'sec-exposed-files', title: 'Arquivos sensíveis não acessíveis', weight: 5, score: exposed.length ? 0 : 1, impact: 'critical', effort: 'low', items: exposed, details: exposed.length ? `Acessíveis publicamente: ${exposed.join(', ')}` : '', recommendation: 'Bloqueie no servidor o acesso a arquivos de configuração, .git e backups, e troque qualquer segredo exposto.' }));

    const sourceMaps = [];
    for (const page of pages.slice(0, 3)) {
      for (const script of page.dom.scripts.filter((item) => item.src && item.src.startsWith(origin)).slice(0, 5)) {
        const response = await request(`${script.src}.map`, { timeoutMs: config.links.timeoutMs, readBody: true });
        if (response.status === 200 && /"mappings"/.test(response.body)) sourceMaps.push(`${script.src}.map`);
      }
    }
    if (!isLocal || sourceMaps.length) {
      checks.push(check({ id: 'sec-source-maps', title: 'Source maps não publicados', weight: 1, score: sourceMaps.length ? 0 : 1, impact: 'low', effort: 'low', items: [...new Set(sourceMaps)], details: sourceMaps.length ? `${new Set(sourceMaps).size} source maps acessíveis.` : '', recommendation: 'Não publique arquivos .map em produção (ou restrinja o acesso).' }));
    }

    if (headers['access-control-allow-origin'] === '*') {
      checks.push(check({ id: 'sec-cors', title: 'CORS não liberado para qualquer origem', weight: 2, score: 0, impact: 'medium', effort: 'low', details: 'Access-Control-Allow-Origin: * no documento principal.', recommendation: 'Restrinja o CORS às origens que precisam acessar.' }));
    }
    return checks;
  }
};
