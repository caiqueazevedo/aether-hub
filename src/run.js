import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ensureSiteRunning } from './core/launcher.js';
import { request } from './core/http.js';
import { scoreCategory, scoreOverall, buildImprovements, grade } from './core/scoring.js';
import { createVisitor, discoverSite, crawl } from './crawl/index.js';
import { parseHTML } from 'linkedom';
import { checkLinks } from './tools/links.js';
import { runNpmAudit } from './tools/npm-audit.js';
import { createAi } from './tools/ai.js';
import { selectAudits } from './audits/index.js';
import { check } from './core/check.js';
import { explainCategory } from './core/explain.js';

export async function runAudit(config, { log = console.log } = {}) {
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outputDir = path.join(config.output.dir, stamp);
  await mkdir(path.join(outputDir, 'screens'), { recursive: true });
  const audits = selectAudits(config.categories);
  const notes = [];
  const note = (message) => {
    notes.push(message);
    log(message);
  };

  const server = await ensureSiteRunning(config, log);
  let visitor = null;
  try {
    log('Descobrindo robots.txt e sitemap…');
    const discovery = await discoverSite(config);
    visitor = await createVisitor(config, outputDir, note);
    log(`Navegando pelas páginas (modo ${visitor.mode === 'browser' ? 'navegador' : 'estático'})…`);
    const mode = visitor.mode;
    const allPages = await crawl(config, visitor, discovery, log);
    const pages = allPages.filter((page) => page.dom && page.status < 400);
    if (!pages.length) throw new Error('Nenhuma página HTML válida foi encontrada.');

    let responsive = { results: [], reason: null };
    const wantsResponsive = audits.some((audit) => audit.id === 'responsive');
    if (wantsResponsive && config.responsive.enabled && visitor.mode === 'browser') {
      log('Medindo responsividade (telas, orientações e zoom)…');
      try {
        const { runResponsive } = await import('./responsive/runner.js');
        const urls = pages.slice(0, config.responsive.pages).map((page) => page.finalUrl);
        responsive = { ...(await runResponsive(visitor.browser, urls, config, outputDir, log)), reason: null };
      } catch (error) {
        responsive = { results: [], reason: `A medição de responsividade falhou: ${error.message.split('\n')[0]}` };
        note(responsive.reason);
      }
    } else if (wantsResponsive) {
      responsive.reason = config.responsive.enabled ? 'Precisa do navegador para medir o layout em cada tela.' : 'Medição de responsividade desligada na configuração.';
    }

    let lighthouse = [];
    if (config.lighthouse.enabled && visitor.mode === 'browser') {
      log('Rodando Lighthouse…');
      try {
        const { runLighthouse } = await import('./tools/lighthouse.js');
        lighthouse = await runLighthouse(pages.slice(0, config.lighthouse.pages).map((page) => page.finalUrl), config, [visitor.executablePath, ...(visitor.fallbackExecutablePaths ?? [])], log);
      } catch (error) {
        note(`Lighthouse não rodou: ${error.message.split('\n')[0]}`);
      }
    } else if (config.lighthouse.enabled) {
      note('Lighthouse precisa do navegador; métricas de velocidade e notas do Lighthouse ficaram de fora.');
    }
    await visitor.close();
    visitor = null;

    log('Verificando links…');
    const links = await checkLinks(pages, config, discovery.origin);
    const notFound = await probeNotFound(discovery.origin);
    const npmAudit = config.project.npmAudit ? await runNpmAudit(config.project.dir) : { available: false, reason: 'npm audit desligado.' };
    const ai = createAi(config, log);
    if (!ai.enabled) note(`IA: ${ai.reason} Texto e Usabilidade usam só heurísticas.`);

    const context = {
      config,
      origin: discovery.origin,
      isLocal: /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(new URL(discovery.origin).hostname),
      mode,
      discovery,
      allPages,
      pages,
      lighthouse,
      responsive,
      links,
      notFound,
      npmAudit,
      ai,
      log
    };

    const categories = [];
    for (const audit of audits) {
      log(`Auditando ${audit.name}…`);
      let checks;
      let data = null;
      try {
        const output = await audit.run(context);
        checks = Array.isArray(output) ? output : output.checks;
        data = Array.isArray(output) ? null : output.data ?? null;
      } catch (error) {
        checks = [check({ id: `${audit.id}-error`, title: `Falha ao auditar ${audit.name}`, score: null, details: error.message })];
        note(`Erro em ${audit.name}: ${error.message}`);
      }
      const score = scoreCategory(checks);
      categories.push({ id: audit.id, name: audit.name, score, grade: grade(score), checks, data });
    }
    const overall = scoreOverall(categories, config.weights);
    for (const category of categories) Object.assign(category, explainCategory(category, categories, config.weights));
    const improvements = buildImprovements(categories, config.weights);
    let adsense;
    if (config.adsense.enabled) {
      try {
        const { runAdsense } = await import('./adsense/index.js');
        adsense = await runAdsense(config, { categories, ai, log, launch: async (settings, logger) => (await import('./crawl/browser.js')).launchBrowser(settings, logger) });
      } catch (error) {
        note(`Avaliação AdSense falhou: ${error.message.split('\n')[0]}`);
      }
    }
    return {
      tool: { name: 'auditor', version: '0.2.0' },
      url: config.url,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      mode: context.mode,
      siteStartedByAudit: server.started,
      pagesAudited: pages.map((page) => ({ url: page.url, finalUrl: page.finalUrl, status: page.status, title: page.dom.title })),
      overall: { score: overall, grade: grade(overall) },
      weights: config.weights,
      categories,
      improvements,
      ...(adsense ? { adsense } : {}),
      notes,
      outputDir
    };
  } finally {
    if (visitor) await visitor.close().catch(() => {});
    await server.stop();
  }
}

async function probeNotFound(origin) {
  const response = await request(new URL(`/site-audit-missing-${Date.now()}`, origin).href);
  let hasLinks = false;
  if (response.body) {
    try {
      hasLinks = parseHTML(response.body).document.querySelectorAll('a[href]').length > 0;
    } catch {
      hasLinks = false;
    }
  }
  return { status: response.status, hasLinks };
}
