import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fixturePath } from './fixtures.js';

const TRIGGER = /^(?:processar|converter|gerar|comprimir|compactar|otimizar|baixar|download|enviar|calcular|criar|executar|run|convert|generate|compress|process|create|start|come[çc]ar)\b/i;

export async function runSmoke(config, { log = () => {}, launch } = {}) {
  const settings = config.adsense;
  if (settings.phase < 3) return { ran: false, reason: `Fase ${settings.phase}: smoke test só a partir da Fase 3.`, results: [] };
  if (!settings.smoke?.length) return { ran: false, reason: 'Fase 3, mas nenhuma ferramenta configurada em adsense.smoke. Não medido.', results: [] };
  let browser;
  try {
    const opened = await launch(config, log);
    browser = opened.browser;
  } catch (error) {
    return { ran: false, reason: `Não foi possível abrir o navegador para o smoke test: ${error.message}`, results: [] };
  }
  const results = [];
  const fixturesDir = path.join(os.tmpdir(), 'auditor-smoke');
  try {
    for (const item of settings.smoke) {
      const url = new URL(item.url, config.url).href;
      const name = item.name || url;
      const started = Date.now();
      const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
      const page = await context.newPage();
      try {
        log(`  smoke: ${name}`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const file = await fixturePath(item.file || 'png', fixturesDir);
        await stat(file);
        const input = page.locator(item.input || 'input[type=file]').first();
        await input.setInputFiles(file, { timeout: 15000 });
        const timeout = item.timeoutMs || settings.smokeTimeoutMs;
        const download = page.waitForEvent('download', { timeout });
        if (item.trigger) await page.locator(item.trigger).first().click({ timeout: 15000 });
        else {
          const buttons = page.locator('button:visible, input[type=submit]:visible, a[role=button]:visible');
          const count = await buttons.count();
          for (let index = 0; index < count; index += 1) {
            const label = ((await buttons.nth(index).innerText().catch(() => '')) || (await buttons.nth(index).getAttribute('value')) || '').trim();
            if (TRIGGER.test(label)) {
              await buttons.nth(index).click({ timeout: 10000 }).catch(() => {});
              break;
            }
          }
        }
        let result = await download.catch(() => null);
        if (!result) {
          const link = page.locator(item.result || 'a[download]').first();
          if (await link.count()) {
            const retry = page.waitForEvent('download', { timeout: 15000 });
            await link.click({ timeout: 10000 }).catch(() => {});
            result = await retry.catch(() => null);
          }
        }
        if (!result) throw new Error('nenhum download de resultado depois de processar');
        const saved = path.join(fixturesDir, `resultado-${results.length}-${result.suggestedFilename()}`);
        await result.saveAs(saved);
        const { size } = await stat(saved);
        if (!size) throw new Error('o arquivo de resultado veio vazio');
        results.push({ name, url, ok: true, bytes: size, ms: Date.now() - started, file: result.suggestedFilename() });
      } catch (error) {
        results.push({ name, url, ok: false, reason: error.message.split('\n')[0], ms: Date.now() - started });
      } finally {
        await context.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return { ran: true, results };
}
