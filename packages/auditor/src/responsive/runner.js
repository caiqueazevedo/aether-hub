import path from 'node:path';
import { buildScenarios } from './scenarios.js';
import { measureResponsive, scaleText } from './measure.js';

async function pool(items, limit, worker) {
  const queue = [...items];
  const runners = Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, async () => {
    while (queue.length) await worker(queue.shift());
  });
  await Promise.all(runners);
}

export async function runResponsive(browser, urls, config, outputDir, log = () => {}) {
  const options = config.responsive;
  const scenarios = buildScenarios(options);
  const results = [];
  let done = 0;
  log(`  ${scenarios.length} telas × ${urls.length} página(s)`);
  await pool(scenarios, options.concurrency, async (scenario) => {
    let context;
    try {
      context = await browser.newContext({
        viewport: scenario.viewport,
        screen: scenario.viewport,
        deviceScaleFactor: scenario.dpr,
        isMobile: scenario.isMobile,
        hasTouch: scenario.hasTouch,
        ignoreHTTPSErrors: true,
        bypassCSP: true
      });
    } catch (error) {
      for (const url of urls) results.push({ scenarioId: scenario.id, url, error: error.message.split('\n')[0] });
      return;
    }
    try {
      for (const [index, url] of urls.entries()) {
        const page = await context.newPage();
        try {
          await page.goto(url, { waitUntil: 'load', timeout: options.timeoutMs });
          await page.waitForTimeout(options.settleMs);
          if (scenario.zoom?.textScale && scenario.zoom.textScale !== 1) {
            await page.evaluate(scaleText, scenario.zoom.textScale);
            await page.waitForTimeout(150);
          }
          const metrics = await page.evaluate(measureResponsive, { longWordMin: options.longWordMin, minFontPx: options.minFontPx });
          let screenshot = null;
          if (options.screenshots && index === 0 && !scenario.supportOnly) {
            const file = path.join(outputDir, 'screens', `resp-${scenario.id.replace(/[^a-z0-9@-]/gi, '_')}.jpg`);
            await page.screenshot({ path: file, type: 'jpeg', quality: 55 }).then(() => (screenshot = file)).catch(() => null);
          }
          results.push({ scenarioId: scenario.id, url, metrics, screenshot });
        } catch (error) {
          results.push({ scenarioId: scenario.id, url, error: error.message.split('\n')[0] });
        } finally {
          await page.close().catch(() => {});
        }
      }
    } finally {
      await context.close().catch(() => {});
      done += 1;
      if (done % 10 === 0 || done === scenarios.length) log(`  ${done}/${scenarios.length} telas medidas`);
    }
  });
  return { scenarios, results };
}
