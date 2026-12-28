import { check, ratioScore, thresholdScore } from '../core/check.js';
import { lighthouseAverage, lighthouseAuditMean, failingLighthouseAudits } from '../tools/lighthouse.js';

const METRICS = [
  { id: 'largest-contentful-paint', title: 'LCP (maior elemento visível)', good: 2500, poor: 4000, unit: 'ms', weight: 4, recommendation: 'Otimize a imagem ou bloco principal, use preload e reduza o tempo de resposta do servidor.' },
  { id: 'cumulative-layout-shift', title: 'CLS (estabilidade do layout)', good: 0.1, poor: 0.25, unit: '', weight: 3, recommendation: 'Reserve espaço para imagens, anúncios e fontes; evite inserir conteúdo acima do que já foi exibido.' },
  { id: 'total-blocking-time', title: 'TBT (tempo de bloqueio do JavaScript)', good: 200, poor: 600, unit: 'ms', weight: 3, recommendation: 'Divida e adie JavaScript pesado; remova scripts que não são usados.' },
  { id: 'first-contentful-paint', title: 'FCP (primeiro conteúdo)', good: 1800, poor: 3000, unit: 'ms', weight: 2, recommendation: 'Reduza CSS e JS que bloqueiam a renderização.' },
  { id: 'speed-index', title: 'Speed Index', good: 3400, poor: 5800, unit: 'ms', weight: 1, recommendation: 'Priorize o conteúdo acima da dobra.' }
];

export default {
  id: 'performance',
  name: 'Velocidade',
  async run({ pages, lighthouse }) {
    const checks = [];
    const lhScore = lighthouseAverage(lighthouse, 'performance');
    if (lhScore !== null) {
      checks.push(check({ id: 'perf-lighthouse', title: 'Nota de performance do Lighthouse', weight: 8, score: lhScore / 100, impact: 'high', effort: 'medium', details: `Média ${Math.round(lhScore)}/100 em ${lighthouse.length} páginas.`, source: 'lighthouse' }));
      for (const metric of METRICS) {
        const value = lighthouseAuditMean(lighthouse, metric.id, 'numericValue');
        if (value === null) continue;
        const shown = metric.unit === 'ms' ? `${(value / 1000).toFixed(1)} s` : value.toFixed(3);
        checks.push(check({ id: `perf-${metric.id}`, title: metric.title, weight: metric.weight, score: thresholdScore(value, metric.good, metric.poor), impact: 'high', effort: 'medium', details: `${shown} (bom: até ${metric.unit === 'ms' ? `${metric.good / 1000} s` : metric.good}).`, recommendation: metric.recommendation, source: 'lighthouse' }));
      }
      for (const failing of failingLighthouseAudits(lighthouse, ['render-blocking-resources', 'unused-javascript', 'unused-css-rules', 'unminified-javascript', 'unminified-css', 'server-response-time', 'uses-text-compression', 'uses-long-cache-ttl', 'font-display', 'bootup-time', 'mainthread-work-breakdown', 'dom-size', 'third-party-summary', 'redirects', 'prioritize-lcp-image'])) {
        checks.push(check({ id: `perf-lh-${failing.id}`, title: failing.title, weight: 1, score: failing.score, impact: 'medium', effort: 'medium', pages: failing.pages, details: failing.displayValue, source: 'lighthouse' }));
      }
    }

    const withTtfb = pages.filter((page) => typeof page.ttfb === 'number');
    if (withTtfb.length) {
      const mean = withTtfb.reduce((sum, page) => sum + page.ttfb, 0) / withTtfb.length;
      const slow = withTtfb.filter((page) => page.ttfb > 800);
      checks.push(check({ id: 'perf-ttfb', title: 'Tempo de resposta do servidor (TTFB)', weight: 3, score: thresholdScore(mean, 600, 1800), impact: 'high', effort: 'medium', pages: slow.map((page) => page.url), details: `Média ${Math.round(mean)} ms.`, recommendation: 'Use cache no servidor/CDN e otimize consultas lentas.' }));
    }

    const measured = pages.filter((page) => Array.isArray(page.requests));
    if (measured.length) {
      const weights = measured.map((page) => ({ page, bytes: page.htmlBytes + page.requests.reduce((sum, req) => sum + (req.size || 0), 0), count: page.requests.length }));
      const heavy = weights.filter((item) => item.bytes > 2.5 * 1024 * 1024);
      const meanBytes = weights.reduce((sum, item) => sum + item.bytes, 0) / weights.length;
      checks.push(check({ id: 'perf-page-weight', title: 'Peso da página (até 2,5 MB)', weight: 3, score: thresholdScore(meanBytes / 1024, 1600, 5000), impact: 'medium', effort: 'medium', pages: heavy.map((item) => item.page.url), details: `Média ${(meanBytes / 1024 / 1024).toFixed(2)} MB por página.`, recommendation: 'Reduza imagens, fontes e scripts; carregue sob demanda o que não aparece de início.' }));
      const manyRequests = weights.filter((item) => item.count > 80);
      checks.push(check({ id: 'perf-request-count', title: 'Quantidade de requisições (até 80)', weight: 1, score: ratioScore(manyRequests.length, weights.length), impact: 'low', effort: 'medium', pages: manyRequests.map((item) => item.page.url), recommendation: 'Agrupe arquivos e remova scripts e fontes que não são essenciais.' }));
      const textAssets = measured.flatMap((page) => page.requests.filter((req) => !req.thirdParty && /javascript|css|html|json|svg/.test(req.contentType || '') && req.size > 1024));
      if (textAssets.length) {
        const uncompressed = textAssets.filter((req) => !req.encoding);
        checks.push(check({ id: 'perf-compression', title: 'Compressão gzip/brotli nos arquivos de texto', weight: 2, score: ratioScore(uncompressed.length, textAssets.length), impact: 'medium', effort: 'low', items: uncompressed.slice(0, 15).map((req) => req.url), details: `${uncompressed.length} de ${textAssets.length} arquivos sem compressão.`, recommendation: 'Ative brotli ou gzip no servidor ou CDN.' }));
      }
      const staticAssets = measured.flatMap((page) => page.requests.filter((req) => !req.thirdParty && ['script', 'stylesheet', 'image', 'font'].includes(req.type) && req.status === 200));
      if (staticAssets.length) {
        const noCache = staticAssets.filter((req) => !/max-age=(\d{5,})|immutable/.test(req.cacheControl || ''));
        checks.push(check({ id: 'perf-cache', title: 'Cache longo para arquivos estáticos', weight: 2, score: ratioScore(noCache.length, staticAssets.length), impact: 'medium', effort: 'low', items: noCache.slice(0, 15).map((req) => req.url), details: `${noCache.length} de ${staticAssets.length} arquivos sem cache de pelo menos um dia.`, recommendation: 'Use nomes com hash e Cache-Control: public, max-age=31536000, immutable.' }));
      }
    }
    const blockingScripts = pages.filter((page) => page.dom.scripts.filter((script) => script.src && !script.async && !script.defer && !script.module).length > 2);
    checks.push(check({ id: 'perf-blocking-scripts', title: 'Scripts sem bloquear a renderização', weight: 2, score: ratioScore(blockingScripts.length, pages.length), impact: 'medium', effort: 'low', pages: blockingScripts.map((page) => page.url), details: 'Páginas com mais de 2 scripts sem async/defer.', recommendation: 'Use defer (ou type="module") nos scripts.' }));
    return checks;
  }
};
