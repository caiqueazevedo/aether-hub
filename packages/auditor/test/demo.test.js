import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/core/config.js';
import { runAudit } from '../src/run.js';
import { writeHtmlReport } from '../src/report/html.js';
import { isReachable } from '../src/core/launcher.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('audits the demo site end to end in static mode', { timeout: 120000 }, async () => {
  const out = await mkdtemp(path.join(tmpdir(), 'site-audit-'));
  try {
    const config = await loadConfig(path.join(root, 'examples/demo-site/site-audit.config.json'), {
      url: 'http://localhost:4311',
      start: { command: 'node server.js', env: { PORT: '4311' } },
      browser: { enabled: false },
      ai: { enabled: false },
      output: { dir: out }
    });
    const report = await runAudit(config, { log: () => {} });
    assert.equal(report.siteStartedByAudit, true);
    assert.equal(await isReachable('http://localhost:4311/', 1000), false);
    assert.equal(report.categories.length, 12);
    const responsive = report.categories.find((category) => category.id === 'responsive');
    assert.ok(responsive.checks.every((item) => item.score === null));
    assert.equal(responsive.score, null);
    const seo = report.categories.find((category) => category.id === 'seo');
    assert.equal(Math.round(seo.checks.reduce((sum, item) => sum + item.lost, 0)), 100 - seo.score);
    assert.ok(report.overall.score > 0 && report.overall.score < 100);
    const ids = report.improvements.map((item) => item.id);
    for (const expected of ['sec-password-get', 'privacy-consent-banner', 'tech-soft-404', 'img-broken', 'seo-structured-data-valid']) assert.ok(ids.includes(expected), `missing ${expected}`);
    assert.ok(!ids.includes('text-placeholder') || report.improvements.find((item) => item.id === 'text-placeholder').pages.length === 1);
    const html = await readFile(await writeHtmlReport(report), 'utf8');
    assert.match(html, /Principais melhorias/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
