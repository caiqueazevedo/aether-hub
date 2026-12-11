const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

export async function runLighthouse(urls, config, executablePaths, log) {
  const [{ default: lighthouse }, chromeLauncher] = await Promise.all([import('lighthouse'), import('chrome-launcher')]);
  const desktopConfig = config.lighthouse.formFactor === 'desktop' ? (await import('lighthouse/core/config/desktop-config.js')).default : undefined;
  const chrome = await launchChrome(chromeLauncher, [executablePaths].flat().filter(Boolean), log);
  const results = [];
  try {
    for (const url of urls) {
      log(`  Lighthouse: ${url}`);
      try {
        const runner = await lighthouse(url, { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: CATEGORIES }, desktopConfig);
        results.push(simplify(url, runner.lhr));
      } catch (error) {
        results.push({ url, error: error.message, categories: {}, audits: {} });
      }
    }
  } finally {
    await chrome.kill();
  }
  return results;
}

async function launchChrome(chromeLauncher, paths, log) {
  const failures = [];
  for (const chromePath of paths) {
    try {
      const chrome = await chromeLauncher.launch({ chromePath, chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'] });
      if (failures.length) log(`  Lighthouse usando ${chromePath}.`);
      return chrome;
    } catch (error) {
      failures.push(`${chromePath}: ${error.message.split('\n')[0]}`);
      if (paths.length > 1) log(`  Lighthouse não abriu ${chromePath}; tentando o próximo navegador.`);
    }
  }
  throw new Error(`nenhum Chrome abriu para o Lighthouse (${failures.join(' | ') || 'nenhum caminho encontrado'})`);
}

function simplify(url, lhr) {
  const categories = Object.fromEntries(Object.entries(lhr.categories).map(([id, category]) => [id, category.score === null ? null : Math.round(category.score * 100)]));
  const audits = {};
  for (const [id, audit] of Object.entries(lhr.audits)) {
    audits[id] = {
      id,
      title: audit.title,
      score: audit.score,
      scoreDisplayMode: audit.scoreDisplayMode,
      numericValue: audit.numericValue ?? null,
      displayValue: audit.displayValue ?? '',
      savingsMs: audit.metricSavings?.LCP ?? audit.details?.overallSavingsMs ?? null,
      savingsBytes: audit.details?.overallSavingsBytes ?? null
    };
  }
  return { url, formFactor: lhr.configSettings?.formFactor ?? null, categories, audits, error: lhr.runtimeError?.message ?? null };
}

export function lighthouseAverage(results, category) {
  const values = results.map((result) => result.categories?.[category]).filter((value) => typeof value === 'number');
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function lighthouseAuditMean(results, auditId, field = 'score') {
  const values = results.map((result) => result.audits?.[auditId]?.[field]).filter((value) => typeof value === 'number');
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function failingLighthouseAudits(results, auditIds) {
  const found = [];
  for (const id of auditIds) {
    const entries = results.map((result) => ({ url: result.url, audit: result.audits?.[id] })).filter((entry) => entry.audit && entry.audit.score !== null && entry.audit.score < 0.9 && ['binary', 'numeric', 'metricSavings'].includes(entry.audit.scoreDisplayMode));
    if (!entries.length) continue;
    const mean = entries.reduce((sum, entry) => sum + entry.audit.score, 0) / entries.length;
    found.push({ id, title: entries[0].audit.title, score: mean, displayValue: entries[0].audit.displayValue, pages: entries.map((entry) => entry.url) });
  }
  return found;
}
