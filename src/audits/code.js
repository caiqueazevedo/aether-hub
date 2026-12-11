import { check, ratioScore, skipped } from '../core/check.js';
import { lighthouseAverage, failingLighthouseAudits } from '../tools/lighthouse.js';

export default {
  id: 'code',
  name: 'Código',
  async run({ pages, lighthouse, npmAudit }) {
    const checks = [];
    const total = pages.length;
    const browserPages = pages.filter((page) => Array.isArray(page.console));
    if (browserPages.length) {
      const withErrors = browserPages.filter((page) => page.console.some((message) => message.type === 'error'));
      checks.push(check({ id: 'code-console-errors', title: 'Sem erros no console', weight: 4, score: ratioScore(withErrors.length, browserPages.length), impact: 'high', effort: 'medium', pages: withErrors.map((page) => page.url), items: [...new Set(withErrors.flatMap((page) => page.console.filter((message) => message.type === 'error').map((message) => message.text)))].slice(0, 20), recommendation: 'Corrija os erros mostrados no console do navegador.' }));
      const withExceptions = browserPages.filter((page) => page.pageErrors.length);
      checks.push(check({ id: 'code-exceptions', title: 'Sem exceções JavaScript não tratadas', weight: 5, score: ratioScore(withExceptions.length, browserPages.length), impact: 'critical', effort: 'medium', pages: withExceptions.map((page) => page.url), items: [...new Set(withExceptions.flatMap((page) => page.pageErrors))].slice(0, 20), recommendation: 'Trate as exceções; elas costumam quebrar partes da página.' }));
      const withWarnings = browserPages.filter((page) => page.console.some((message) => message.type === 'warning'));
      checks.push(check({ id: 'code-console-warnings', title: 'Poucos avisos no console', weight: 1, score: ratioScore(withWarnings.length, browserPages.length), impact: 'low', effort: 'low', pages: withWarnings.map((page) => page.url) }));
    } else {
      checks.push(skipped('code-console', 'Erros de JavaScript no console', 'Precisa do navegador para capturar o console.', 5));
    }

    const measured = pages.filter((page) => Array.isArray(page.requests));
    if (measured.length) {
      const failing = measured.filter((page) => page.requests.some((req) => req.failed && !req.thirdParty));
      checks.push(check({ id: 'code-failed-requests', title: 'Recursos do próprio site carregam sem erro', weight: 4, score: ratioScore(failing.length, measured.length), impact: 'high', effort: 'low', details: `${failing.length} de ${measured.length} páginas com arquivos que dão erro.`, pages: failing.map((page) => page.url), items: [...new Set(failing.flatMap((page) => page.requests.filter((req) => req.failed && !req.thirdParty).map((req) => `${req.url} → ${req.status || req.error || 'falhou'}`)))].slice(0, 20), recommendation: 'Corrija caminhos de scripts, CSS, fontes e imagens que dão erro.' }));
    }

    if (npmAudit?.available) {
      const counts = npmAudit.counts;
      const weighted = (counts.critical ?? 0) * 10 + (counts.high ?? 0) * 5 + (counts.moderate ?? 0) * 2 + (counts.low ?? 0);
      checks.push(check({ id: 'code-dependencies', title: 'Dependências sem vulnerabilidades conhecidas', weight: 5, score: Math.max(0, 1 - weighted / 30), impact: counts.critical || counts.high ? 'critical' : 'medium', effort: 'low', items: npmAudit.packages.map((item) => `${item.name} (${item.severity}${item.fixAvailable ? ', correção disponível' : ''})`), details: `Críticas: ${counts.critical ?? 0}, altas: ${counts.high ?? 0}, moderadas: ${counts.moderate ?? 0}, baixas: ${counts.low ?? 0}.`, recommendation: 'Rode npm audit fix e atualize os pacotes listados.', source: 'npm-audit' }));
    } else {
      checks.push(skipped('code-dependencies', 'Dependências sem vulnerabilidades conhecidas', npmAudit?.reason ?? 'npm audit não executado.', 5));
    }

    const inlineHandlers = pages.filter((page) => page.dom.inlineHandlers > 5);
    checks.push(check({ id: 'code-inline-handlers', title: 'Poucos handlers inline (onclick=…)', weight: 1, score: ratioScore(inlineHandlers.length, total), impact: 'low', effort: 'medium', pages: inlineHandlers.map((page) => page.url), recommendation: 'Mova os eventos para arquivos JS; facilita CSP e manutenção.' }));

    const lhScore = lighthouseAverage(lighthouse, 'best-practices');
    if (lhScore !== null) {
      checks.push(check({ id: 'code-lighthouse', title: 'Boas práticas (Lighthouse)', weight: 4, score: lhScore / 100, impact: 'medium', effort: 'medium', details: `Média ${Math.round(lhScore)}/100.`, source: 'lighthouse' }));
      for (const failing of failingLighthouseAudits(lighthouse, ['deprecations', 'errors-in-console', 'valid-source-maps', 'inspector-issues', 'no-vulnerable-libraries', 'doctype', 'charset', 'third-party-cookies'])) {
        checks.push(check({ id: `code-lh-${failing.id}`, title: failing.title, weight: 1, score: failing.score, impact: 'medium', effort: 'low', pages: failing.pages, details: failing.displayValue, source: 'lighthouse' }));
      }
    }
    return checks;
  }
};
