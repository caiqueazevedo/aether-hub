import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, mergeDeep } from '../src/core/config.js';

const PAGE = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fixture</title>
<style>
body{margin:0;font-family:sans-serif}
header{position:fixed;top:0;left:0;right:0;height:300px;background:#eee}
main{padding-top:310px}
.wide{width:900px;background:#fcc}
.vw{font-size:1.4vw}
.box{height:40px;overflow:hidden;width:200px}
img.squash{width:300px;height:60px}
</style></head><body>
<header>Cabeçalho alto</header>
<main>
<div class="wide">Bloco com largura fixa de 900px</div>
<p class="vw">Texto corrido com fonte só em vw, que não cresce com o zoom do navegador. Texto corrido com fonte só em vw, que não cresce com o zoom do navegador.</p>
<p>Veja <a href="#">https://exemplo.com.br/um/caminho/extremamente/longo/sem/espaco/nenhum/para/quebrar</a></p>
<div class="box"><span>Texto que não cabe na caixa de altura fixa e acaba escondido porque a caixa tem overflow hidden.</span></div>
<img class="squash" alt="quadrado" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDAiIGhlaWdodD0iMTAwIi8+">
</main></body></html>`;

test('measures a broken page in a real browser', { timeout: 180000 }, async (t) => {
  let browser;
  try {
    const { launchBrowser } = await import('../src/crawl/browser.js');
    ({ browser } = await launchBrowser(mergeDeep(DEFAULT_CONFIG, {})));
  } catch (error) {
    t.skip(`sem navegador: ${error.message.split('\n')[0]}`);
    return;
  }
  const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const out = await mkdtemp(path.join(tmpdir(), 'auditor-resp-'));
  try {
    await mkdir(path.join(out, 'screens'));
    const { runResponsive } = await import('../src/responsive/runner.js');
    const { analyzeResponsive } = await import('../src/responsive/analyze.js');
    const config = mergeDeep(DEFAULT_CONFIG, { responsive: { only: ['mobile-390x844-portrait', 'mobile-844x390-landscape', 'desktop-1366x768-landscape', 'zoom-browser-200-desktop-1366x768-landscape'] } });
    const url = `http://127.0.0.1:${server.address().port}/`;
    const measured = await runResponsive(browser, [url], config, out);
    assert.ok(measured.results.every((item) => item.metrics), JSON.stringify(measured.results.map((item) => item.error)));
    const { checks } = analyzeResponsive({ ...measured, origin: new URL(url).origin });
    const byId = Object.fromEntries(checks.map((item) => [item.id, item]));
    assert.ok(byId['resp-overflow'].score < 1, 'overflow');
    assert.ok(byId['resp-long-words'].score < 1, 'long words');
    assert.ok(byId['resp-text-clipped'].score < 1, 'clipped text');
    assert.ok(byId['resp-fixed-cover'].score < 1, 'fixed header');
    assert.ok(byId['resp-font-zoom'].score < 1, 'vw font');
  } finally {
    await browser.close();
    server.close();
    await rm(out, { recursive: true, force: true });
  }
});
