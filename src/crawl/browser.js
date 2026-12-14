import { chromium, devices } from 'playwright';
import axe from 'axe-core';
import { extractDom, extractMobile, extractRendered } from './extract.js';
import { isThirdParty } from './urls.js';
import { browserCandidates, describeCandidate } from './chrome.js';

export async function launchBrowser(config, log = () => {}) {
  const candidates = browserCandidates(config);
  const failures = [];
  for (const candidate of candidates) {
    try {
      const browser = await chromium.launch({ headless: config.browser.headless, executablePath: candidate.executablePath ?? undefined });
      if (failures.length) log(`Navegador aberto com ${describeCandidate(candidate)}.`);
      return { browser, executablePath: candidate.executablePath ?? chromium.executablePath(), fallbacks: candidates.filter((item) => item !== candidate && item.executablePath).map((item) => item.executablePath) };
    } catch (error) {
      failures.push(`${describeCandidate(candidate)}: ${error.message.split('\n')[0]}`);
      if (candidates.length > 1) log(`Não abriu ${describeCandidate(candidate)}; tentando o próximo navegador.`);
    }
  }
  throw new Error(`nenhum navegador abriu (${failures.join(' | ')})`);
}

export async function createBrowserVisitor(config, outputDir, log) {
  const { browser, executablePath, fallbacks } = await launchBrowser(config, log);
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 }, bypassCSP: true, ignoreHTTPSErrors: true });
  const mobileDevice = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const mobile = await browser.newContext({ ...mobileDevice, bypassCSP: true, ignoreHTTPSErrors: true });
  let visited = 0;

  return {
    mode: 'browser',
    browser,
    executablePath,
    fallbackExecutablePaths: fallbacks,
    async visit(url) {
      visited += 1;
      const snapshot = await visitDesktop(desktop, url, config, outputDir, visited);
      if (snapshot.isHtml) {
        snapshot.mobile = await visitMobile(mobile, snapshot.finalUrl, outputDir, visited, visited <= (config.ai.maxPages ?? 5));
        if (snapshot.mobile?.screenshot) snapshot.screenshots.mobile = snapshot.mobile.screenshot;
      }
      snapshot.cookies = (await desktop.cookies()).map((cookie) => ({
        name: cookie.name,
        domain: cookie.domain,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        expires: cookie.expires,
        thirdParty: isThirdParty(`https://${cookie.domain.replace(/^\./, '')}`, url)
      }));
      return snapshot;
    },
    async close() {
      await browser.close();
    }
  };
}

async function visitDesktop(context, url, config, outputDir, index) {
  const page = await context.newPage();
  const consoleMessages = [];
  const pageErrors = [];
  const requests = [];
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) consoleMessages.push({ type: message.type(), text: message.text().slice(0, 500) });
  });
  page.on('pageerror', (error) => pageErrors.push(error.message.slice(0, 500)));
  page.on('requestfinished', async (req) => {
    const response = await req.response().catch(() => null);
    const sizes = await req.sizes().catch(() => null);
    const headers = response ? await response.allHeaders().catch(() => ({})) : {};
    requests.push({
      url: req.url(),
      type: req.resourceType(),
      status: response?.status() ?? 0,
      size: sizes ? sizes.responseBodySize : 0,
      contentType: headers['content-type'] || '',
      cacheControl: headers['cache-control'] || '',
      encoding: headers['content-encoding'] || '',
      thirdParty: isThirdParty(req.url(), url),
      failed: !response || response.status() >= 400
    });
  });
  page.on('requestfailed', (req) => {
    requests.push({ url: req.url(), type: req.resourceType(), status: 0, size: 0, thirdParty: isThirdParty(req.url(), url), failed: true, error: req.failure()?.errorText });
  });

  const started = Date.now();
  let response = null;
  let error = null;
  try {
    response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
  } catch (navigationError) {
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    } catch (fallbackError) {
      error = fallbackError.message;
    }
  }
  const loadMs = Date.now() - started;
  const chain = [];
  if (response) {
    let current = response.request();
    const redirects = [];
    while (current.redirectedFrom()) {
      current = current.redirectedFrom();
      redirects.unshift(current);
    }
    for (const redirect of redirects) {
      const redirectResponse = await redirect.response().catch(() => null);
      chain.push({ url: redirect.url(), status: redirectResponse?.status() ?? 0 });
    }
    chain.push({ url: response.url(), status: response.status() });
  }
  const headers = response ? await response.allHeaders() : {};
  const isHtml = (headers['content-type'] || '').includes('html');
  const finalUrl = page.url();
  let dom = null;
  let rendered = null;
  let axeResult = null;
  const screenshots = {};
  if (isHtml && !error) {
    dom = await page.evaluate(extractDom, finalUrl);
    rendered = await page.evaluate(extractRendered);
    axeResult = await runAxe(page);
    if (index <= (config.ai.maxPages ?? 5)) {
      const file = `${outputDir}/screens/desktop-${index}.jpg`;
      await page.screenshot({ path: file, type: 'jpeg', quality: 60 }).catch(() => null);
      screenshots.desktop = file;
    }
  }
  const htmlBytes = response ? (await response.body().catch(() => Buffer.alloc(0))).length : 0;
  const navigationTiming = await page.evaluate(() => {
    const entry = performance.getEntriesByType('navigation')[0];
    return entry ? { ttfb: entry.responseStart - entry.requestStart, domContentLoaded: entry.domContentLoadedEventEnd, load: entry.loadEventEnd } : null;
  }).catch(() => null);
  await page.close();
  return {
    url,
    finalUrl,
    status: response?.status() ?? 0,
    error,
    redirectChain: chain,
    headers,
    ttfb: navigationTiming?.ttfb ?? null,
    loadMs,
    timing: navigationTiming,
    htmlBytes,
    isHtml,
    dom,
    rendered,
    requests,
    console: consoleMessages,
    pageErrors,
    axe: axeResult,
    screenshots,
    mobile: null,
    cookies: []
  };
}

async function runAxe(page) {
  try {
    await page.addScriptTag({ content: axe.source });
    return await page.evaluate(async () => {
      const result = await window.axe.run(document, { resultTypes: ['violations', 'incomplete'] });
      const simplify = (rule) => ({
        id: rule.id,
        impact: rule.impact,
        help: rule.help,
        helpUrl: rule.helpUrl,
        tags: rule.tags,
        nodes: rule.nodes.length,
        targets: rule.nodes.slice(0, 5).map((node) => node.target.join(' '))
      });
      return { violations: result.violations.map(simplify), passes: result.passes.length, incomplete: result.incomplete.length };
    });
  } catch (error) {
    return { error: error.message, violations: [] };
  }
}

async function visitMobile(context, url, outputDir, index, takeScreenshot) {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(300);
    const metrics = await page.evaluate(extractMobile);
    if (takeScreenshot) {
      const file = `${outputDir}/screens/mobile-${index}.jpg`;
      await page.screenshot({ path: file, type: 'jpeg', quality: 60 }).catch(() => null);
      metrics.screenshot = file;
    }
    return metrics;
  } catch (error) {
    return { error: error.message };
  } finally {
    await page.close();
  }
}
