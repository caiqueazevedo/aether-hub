import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright-core';
import { exec } from '../src/infra/exec.ts';
import { frameNames, nameForWidth, parseViewport, prepareDesignDir, type DesignBundle } from '../src/design/bundle.ts';
import { browserAvailable, launchBrowser } from '../src/design/browser.ts';
import { intakeClaudeDesign } from '../src/design/claude-design.ts';
import { distill, FigmaApi, intakeFigma, parseFigmaUrl, pickAssets, type FigmaNode } from '../src/design/figma.ts';
import { intakeImages } from '../src/design/images.ts';
import { designKit, sourceOf } from '../src/design/kit.ts';
import { serveStatic } from '../src/design/preview.ts';
import { checkFrames, comparePng, hotRegions, visualReport } from '../src/design/visual.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-design-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A solid PNG, with optional rectangles painted over it. */
function png(width: number, height: number, color: number[], boxes: { x: number; y: number; w: number; h: number; color: number[] }[] = []): PNG {
  const img = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const box = boxes.find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h);
      img.data.set([...(box?.color ?? color), 255], (y * width + x) * 4);
    }
  }
  return img;
}

describe('the design bundle', () => {
  it('lives in .design, which git ignores whole without touching the repo', async () => {
    const sh = (cmd: string) => exec(cmd, { cwd: dir, timeoutMs: 30_000 });
    await sh('git init -q');
    prepareDesignDir(dir);
    writeFileSync(join(dir, '.design', 'preview', 'desktop.html'), '<html></html>');
    writeFileSync(join(dir, 'App.tsx'), 'x');
    expect(readFileSync(join(dir, '.design', '.gitignore'), 'utf8')).toBe('*\n');
    expect((await sh('git status --porcelain --untracked-files=all')).stdout.trim()).toBe('?? App.tsx');
  });

  it('names screens so a harness path is always safe and unique', () => {
    expect(frameNames(['Desktop', 'Home / Mobile', 'Desktop', ''])).toEqual(['desktop', 'home-mobile', 'desktop-2', 'tela']);
    expect(parseViewport('1440x900')).toEqual({ width: 1440, height: 900 });
    expect(() => parseViewport('1440')).toThrow('LARGURAxALTURA');
    expect([1440, 768, 390].map(nameForWidth)).toEqual(['desktop', 'tablet', 'mobile']);
  });

  it('tells a Figma link, a Claude Design export and a folder of images apart', () => {
    mkdirSync(join(dir, 'export'));
    writeFileSync(join(dir, 'export', 'index.html'), '<html></html>');
    mkdirSync(join(dir, 'pngs'));
    writeFileSync(join(dir, 'pngs', 'desktop.png'), '');
    writeFileSync(join(dir, 'home.zip'), '');
    expect(sourceOf('https://www.figma.com/design/AbC123/Hub?node-id=12-34')).toBe('figma');
    expect(sourceOf(join(dir, 'home.zip'))).toBe('claude-design');
    expect(sourceOf(join(dir, 'export'))).toBe('claude-design');
    expect(sourceOf(join(dir, 'pngs'))).toBe('images');
    expect(() => sourceOf('https://claude.ai/design/p/123')).toThrow('Download as .zip');
    expect(() => sourceOf(join(dir, 'nada'))).toThrow('nao encontrado');
  });
});

describe('pixel comparison', () => {
  it('finds nothing between identical images', () => {
    const cmp = comparePng(png(64, 64, [10, 10, 10]), png(64, 64, [10, 10, 10]));
    expect(cmp.mismatch).toBe(0);
    expect(cmp.regions).toEqual([]);
  });

  it('measures a difference and says where it is, biggest first', () => {
    const ref = png(200, 100, [0, 0, 0]);
    const act = png(200, 100, [0, 0, 0], [
      { x: 10, y: 10, w: 20, h: 20, color: [255, 255, 255] },
      { x: 120, y: 40, w: 60, h: 40, color: [255, 255, 255] },
    ]);
    const cmp = comparePng(ref, act);
    expect(cmp.mismatch).toBeCloseTo((20 * 20 + 60 * 40) / (200 * 100), 3);
    expect(cmp.regions).toHaveLength(2);
    expect(cmp.regions[0]).toMatchObject({ x: 96, y: 32, width: 96, height: 64 }); // the 60×40 box at 120,40, on the 32 px grid
    expect(cmp.crops[0].reference.width).toBe(cmp.crops[0].actual.width);
  });

  it('counts a size difference: the missing area is different, not ignored', () => {
    const cmp = comparePng(png(100, 100, [0, 0, 0]), png(100, 120, [0, 0, 0]));
    expect([cmp.width, cmp.height]).toEqual([100, 120]);
    expect(cmp.mismatch).toBeCloseTo(20 / 120, 3);
  });

  it('joins neighbouring hot cells into one region', () => {
    const mask = Buffer.alloc(128 * 64 * 4);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) mask.set([255, 0, 0, 255], (y * 128 + x) * 4);
    expect(hotRegions(mask, 128, 64)).toEqual([{ x: 0, y: 0, width: 64, height: 64, pixels: 4096, share: 1 }]);
  });
});

const frameNode: FigmaNode = {
  id: '1:2',
  name: 'Desktop',
  type: 'FRAME',
  absoluteBoundingBox: { x: 100, y: 200, width: 400, height: 300 },
  fills: [{ type: 'SOLID', color: { r: 0.043, g: 0.043, b: 0.047, a: 1 } }],
  layoutMode: 'VERTICAL',
  paddingTop: 24,
  paddingRight: 32,
  paddingBottom: 24,
  paddingLeft: 32,
  itemSpacing: 12,
  children: [
    {
      id: '1:3',
      name: 'Title',
      type: 'TEXT',
      absoluteBoundingBox: { x: 132, y: 224, width: 200, height: 28 },
      characters: 'Agent Hub',
      style: { fontFamily: 'Nunito', fontWeight: 700, fontSize: 20, lineHeightPx: 28, letterSpacing: 0.2 },
      fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 0.8 }],
      styles: { text: 'S:1' },
    },
    {
      id: '1:4',
      name: 'icon/bot',
      type: 'INSTANCE',
      componentId: 'C:1',
      absoluteBoundingBox: { x: 444, y: 224, width: 24, height: 24 },
      children: [{ id: '1:5', name: 'Vector', type: 'VECTOR', absoluteBoundingBox: { x: 446, y: 226, width: 20, height: 20 } }],
    },
    {
      id: '1:6',
      name: 'Card',
      type: 'RECTANGLE',
      absoluteBoundingBox: { x: 132, y: 264, width: 336, height: 120 },
      cornerRadius: 12,
      fills: [{ type: 'IMAGE', imageRef: 'abcdef1234567890' }],
      effects: [{ type: 'DROP_SHADOW', radius: 24, offset: { x: 0, y: 8 }, spread: 0, color: { r: 0, g: 0, b: 0, a: 0.4 } }],
    },
    { id: '1:7', name: 'Hidden', type: 'TEXT', visible: false, characters: 'no' },
  ],
};

describe('Figma', () => {
  it('reads the file and the frame from the link Figma copies', () => {
    expect(parseFigmaUrl('https://www.figma.com/design/AbC123/Agent-Hub?node-id=12-34&t=x')).toEqual({ fileKey: 'AbC123', nodeId: '12:34' });
    expect(parseFigmaUrl('https://figma.com/file/Key9/x?node-id=1%3A2')).toEqual({ fileKey: 'Key9', nodeId: '1:2' });
    expect(() => parseFigmaUrl('https://www.figma.com/design/AbC123/Hub')).toThrow('Copy link to selection');
  });

  it('writes every value that decides the look, relative to the frame, and skips hidden layers', () => {
    const spec = distill(frameNode, { components: { 'C:1': 'Icons/Bot' }, styles: { 'S:1': 'Heading/H2' }, assets: new Map([['1:4', '.design/assets/icon-bot.svg']]) });
    expect(spec).toContain('- FRAME "Desktop" 0,0 400×300 | column pad 24 32 24 32 gap 12 main min cross min | fill #0B0B0C');
    expect(spec).toContain('TEXT "Title" 32,24 200×28 | Nunito 700 20/28 ls 0.2 #FFFFFFCC "Agent Hub" | estilo text "Heading/H2"');
    expect(spec).toContain('INSTANCE "icon/bot" (Icons/Bot) 344,24 24×24 | → .design/assets/icon-bot.svg');
    expect(spec).not.toContain('"Vector"'); // inside the exported icon
    expect(spec).toContain('radius 12 | shadow 0 8 24 0 #00000066');
    expect(spec).not.toContain('Hidden');
    expect(spec).toContain('- cores: #0B0B0C (1×); #FFFFFFCC (1×)');
  });

  it('picks icons and loose small vectors to export, never their insides', () => {
    expect(pickAssets(frameNode, { 'C:1': 'Icons/Bot' }).map((n) => n.id)).toEqual(['1:4']);
  });

  describe('intake over the API', () => {
    const png1 = PNG.sync.write(png(400, 300, [11, 11, 12]));
    function fakeFigma(status = 200) {
      const calls: string[] = [];
      const json = (body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      const fetchImpl = (async (input: string | URL) => {
        const url = String(input);
        calls.push(url.replace('https://api.figma.com', '').split('?')[0]);
        if (status !== 200) return new Response('no', { status, headers: status === 429 ? { 'retry-after': '60' } : {} });
        if (url.endsWith('/meta')) return json({ file: { version: '42' } });
        if (url.includes('/nodes')) return json({ nodes: { '1:2': { document: frameNode, components: { 'C:1': { name: 'Icons/Bot' } }, styles: { 'S:1': { name: 'Heading/H2' } } } } });
        if (url.includes('/v1/images/') && url.includes('format=png')) return json({ err: null, images: { '1:2': 'https://s3/frame.png' } });
        if (url.includes('/v1/images/') && url.includes('format=svg')) return json({ err: null, images: { '1:4': 'https://s3/icon.svg' } });
        if (url.endsWith('/images')) return json({ meta: { images: { abcdef1234567890: 'https://s3/fill.png' } } });
        if (url === 'https://s3/frame.png' || url === 'https://s3/fill.png') return new Response(png1);
        if (url === 'https://s3/icon.svg') return new Response('<svg/>');
        throw new Error(`unexpected ${url}`);
      }) as typeof fetch;
      return { calls, fetchImpl };
    }
    const link = 'https://www.figma.com/design/AbC123/Hub?node-id=1-2';

    it('builds the bundle, and a second task on the same version costs no API call', async () => {
      const { calls, fetchImpl } = fakeFigma();
      const api = new FigmaApi('tok', fetchImpl);
      const wt = join(dir, 'wt');
      const bundle = await intakeFigma({ refs: [link], worktree: wt, api, cacheDir: join(dir, 'cache') });
      expect(bundle).toMatchObject({ source: 'figma', frames: [{ name: 'desktop', width: 400, height: 300, scale: 1, reference: '.design/reference/desktop.png' }] });
      expect(bundle.assets).toEqual(['.design/assets/icon-bot.svg', '.design/assets/card-abcdef12.png']);
      expect(readFileSync(join(wt, '.design', 'spec.md'), 'utf8')).toContain('Nunito 700 20/28');
      expect(calls.filter((c) => c.startsWith('/v1/'))).toEqual(['/v1/files/AbC123/meta', '/v1/files/AbC123/nodes', '/v1/images/AbC123', '/v1/images/AbC123', '/v1/files/AbC123/images']);

      calls.length = 0;
      await intakeFigma({ refs: [link], worktree: join(dir, 'wt2'), api, cacheDir: join(dir, 'cache') });
      expect(calls.filter((c) => c.startsWith('/v1/'))).toEqual(['/v1/files/AbC123/meta']);
    });

    it.each([
      [403, 'escopo file_content:read'],
      [404, 'confira o link'],
      [429, 'tente de novo em 60 s'],
    ])('explains a %i in words the Caique can act on', async (status, text) => {
      const { fetchImpl } = fakeFigma(status);
      await expect(intakeFigma({ refs: [link], worktree: join(dir, 'wt'), api: new FigmaApi('tok', fetchImpl), cacheDir: join(dir, 'cache') })).rejects.toThrow(text);
    });

    it('asks for the token before anything else', async () => {
      const kit = designKit({ env: process.env, figmaToken: null, figmaTokenEnv: 'AGENT_TEAM_FIGMA_TOKEN', cacheDir: dir, evidenceDir: dir, browser: 'msedge', maxMismatch: { figma: 0.02, 'claude-design': 0.005, images: 0.02 } });
      await expect(kit.prepare({ refs: [link], viewports: [], worktree: join(dir, 'wt') })).rejects.toThrow('defina AGENT_TEAM_FIGMA_TOKEN');
    });
  });
});

describe('a design the owner uploaded to the hub', () => {
  const ref = 'hub:uploads/0f0f0f0f-0000-4000-8000-000000000000/';
  const kit = (resolve?: (ref: string) => Promise<string>) =>
    designKit({ env: process.env, figmaToken: null, figmaTokenEnv: 'X', cacheDir: dir, evidenceDir: dir, browser: 'msedge', maxMismatch: { figma: 0.02, 'claude-design': 0.005, images: 0.02 }, resolve });

  it('is fetched first, then read like any local design', async () => {
    const src = join(dir, 'baixado');
    mkdirSync(src);
    writeFileSync(join(src, 'desktop.png'), PNG.sync.write(png(40, 30, [1, 2, 3])));
    const asked: string[] = [];
    const bundle = await kit(async (r) => {
      asked.push(r);
      return src;
    }).prepare({ refs: [ref], viewports: [], worktree: join(dir, 'wt') });
    expect(asked).toEqual([ref]);
    expect(bundle).toMatchObject({ source: 'images', frames: [{ name: 'desktop', width: 40, height: 30 }] });
  });

  it('cannot be read by a run without the hub', async () => {
    await expect(kit().prepare({ refs: [ref], viewports: [], worktree: join(dir, 'wt') })).rejects.toThrow('nao tem hub');
  });
});

describe('a folder of images', () => {
  it('takes each PNG as a screen, with its scale from @2x, and the assets folder as assets', () => {
    const src = join(dir, 'export');
    mkdirSync(join(src, 'assets'), { recursive: true });
    writeFileSync(join(src, 'Desktop@2x.png'), PNG.sync.write(png(80, 60, [1, 2, 3])));
    writeFileSync(join(src, 'assets', 'logo.svg'), '<svg/>');
    const bundle = intakeImages({ ref: src, worktree: join(dir, 'wt') });
    expect(bundle.frames).toEqual([{ name: 'desktop', width: 40, height: 30, scale: 2, reference: '.design/reference/desktop.png' }]);
    expect(bundle).toMatchObject({ source: 'images', spec: null, assets: ['.design/assets/logo.svg'] });
  });
});

const hasBrowser = await browserAvailable('msedge');

describe.skipIf(!hasBrowser)('in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchBrowser('msedge');
  });
  afterAll(async () => {
    await browser.close();
  });

  it('turns a Claude Design export into references and a spec, even when it loads ES modules', async () => {
    const src = join(dir, 'export');
    mkdirSync(src);
    writeFileSync(join(src, 'style.css'), 'body{margin:0;font:18px/24px sans-serif} .card{background:rgb(12,34,56);padding:16px;border-radius:12px;height:200px}');
    writeFileSync(join(src, 'app.js'), "document.querySelector('.card').textContent = 'Custo de hoje';");
    writeFileSync(join(src, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><div class="card"></div><script type="module" src="app.js"></script></body></html>');
    const wt = join(dir, 'wt');
    const bundle = await intakeClaudeDesign({ ref: src, viewports: ['800x600', '390x844'], worktree: wt, browser });
    expect(bundle.frames.map((f) => [f.name, f.width, f.height])).toEqual([
      ['tablet', 800, 600],
      ['mobile', 390, 844],
    ]);
    const spec = readFileSync(join(wt, '.design', 'spec.md'), 'utf8');
    expect(spec).toContain('div.card "Custo de hoje" 0,0 800×232'); // 200 + 16 px of padding on each side
    expect(spec).toContain('bg rgb(12, 34, 56)');
    expect(spec).toContain('radius 12px');
    expect(bundle.sourceDir).toBe('.design/source');
  });

  it("renders every screen of a handoff prototype, frozen in time and without motion, the README first", async () => {
    const kit = join(dir, 'handoff', 'ui_kits', 'demo');
    mkdirSync(kit, { recursive: true });
    mkdirSync(join(dir, 'handoff', 'references'));
    writeFileSync(join(dir, 'handoff', 'README.md'), '# Handoff: demo\nValores finais.');
    writeFileSync(join(dir, 'handoff', 'references', 'mood.png'), PNG.sync.write(png(8, 8, [1, 2, 3])));
    writeFileSync(join(kit, 'data.js'), "window.DEMO_DATA = { segments: [{ slug: 's1' }], agents: [{ slug: 'a1' }] };");
    writeFileSync(
      join(kit, 'index.html'),
      `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}</style></head><body><div id="app"></div>
<script src="data.js"></script>
<script>
  const route = JSON.parse(localStorage.getItem('demo-kit-route') || '{"view":"home"}');
  const label = route.view === 'home' ? 'Inicio' : route.view === 'segment' ? 'Segmento ' + route.slug : route.view === 'agent' ? 'Agente ' + route.slug : '?';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById('app').innerHTML = '<h1>' + label + '</h1><p>' + new Date().toISOString() + '</p><p>reduce=' + reduce + '</p>';
</script></body></html>`,
    );
    const wt = join(dir, 'wt');
    const bundle = await intakeClaudeDesign({ ref: join(dir, 'handoff'), viewports: ['800x600'], worktree: wt, browser });

    expect(bundle.frames.map((f) => [f.name, f.width, f.height])).toEqual([
      ['home', 800, 600],
      ['segment-s1', 800, 600],
      ['agent-a1', 800, 600],
    ]);
    const spec = readFileSync(join(wt, '.design', 'spec.md'), 'utf8');
    for (const text of ['h1 "Inicio"', 'h1 "Segmento s1"', 'h1 "Agente a1"', '"2026-01-15T15:00:00.000Z"', '"reduce=true"']) expect(spec).toContain(text);
    expect(spec).toContain('Leia primeiro o README do pacote: .design/source/README.md');
    expect(spec).toContain('Referencias de estilo (nao sao alvo de pixel): .design/source/references/mood.png');
    expect(bundle.notes?.[0]).toContain('routes of the prototype .design/source/ui_kits/demo/index.html');
    expect(bundle.notes?.[0]).toContain('segment-s1: {"view":"segment","slug":"s1"}');
  });

  it.skipIf(process.platform !== 'win32')('opens a real .zip export with the Windows tar, whatever tar comes first on the PATH', async () => {
    const src = join(dir, 'export');
    mkdirSync(src);
    writeFileSync(join(src, 'index.html'), '<!doctype html><html><body style="margin:0"><div style="height:120px;background:#123">Home</div></body></html>');
    const zip = join(dir, 'home.zip');
    const made = await exec(`"${join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')}" -a -c -f "${zip}" -C "${src}" index.html`, { cwd: dir, timeoutMs: 30_000 });
    expect(made.code).toBe(0);
    expect(readFileSync(zip).subarray(0, 2).toString()).toBe('PK');
    const bundle = await intakeClaudeDesign({ ref: zip, viewports: ['400x300'], worktree: join(dir, 'wt'), browser });
    expect(bundle.frames[0]).toMatchObject({ name: 'mobile', width: 400, height: 300 });
  });

  it('passes a harness that matches its reference and fails one that does not, pointing at the region', async () => {
    const wt = join(dir, 'wt');
    prepareDesignDir(wt);
    const page = (color: string, height = 300) =>
      `<!doctype html><html><body style="margin:0;background:#000"><div style="height:${height}px;padding:40px;box-sizing:border-box"><div style="width:120px;height:80px;background:${color}"></div></div></body></html>`;
    writeFileSync(join(wt, '.design', 'preview', 'desktop.html'), page('#fff'));
    writeFileSync(join(wt, '.design', 'reference', 'desktop.png'), PNG.sync.write(png(400, 300, [0, 0, 0], [{ x: 40, y: 40, w: 120, h: 80, color: [255, 255, 255] }])));
    const bundle: DesignBundle = { source: 'claude-design', frames: [{ name: 'desktop', width: 400, height: 300, scale: 1, reference: '.design/reference/desktop.png' }], spec: null, assets: [], sourceDir: null };
    const server = await serveStatic(wt);
    try {
      const pass = await checkFrames({ worktree: wt, bundle, url: server.url, browser, maxMismatch: 0.005 });
      expect(pass).toMatchObject({ ok: true, frames: [{ ok: true, mismatch: 0, error: null }] });

      writeFileSync(join(wt, '.design', 'preview', 'desktop.html'), page('#f00'));
      const fail = await checkFrames({ worktree: wt, bundle, url: server.url, browser, maxMismatch: 0.005 });
      expect(fail.ok).toBe(false);
      expect(fail.frames[0].mismatch).toBeCloseTo((120 * 80) / (400 * 300), 2);
      expect(fail.frames[0].regions[0]).toMatchObject({ x: 32, y: 32, width: 128, height: 96 }); // the box at 40..159 × 40..119, on the 32 px grid
      expect(existsSync(join(wt, fail.frames[0].images!.crops[0]))).toBe(true);

      writeFileSync(join(wt, '.design', 'preview', 'desktop.html'), page('#fff', 340));
      const taller = await checkFrames({ worktree: wt, bundle, url: server.url, browser, maxMismatch: 0.5 });
      expect(taller.ok).toBe(false); // within the limit, but not the same size
      expect(visualReport(taller, bundle.frames)).toContain('altura +40');

      rmSync(join(wt, '.design', 'preview', 'desktop.html'));
      const missing = await checkFrames({ worktree: wt, bundle, url: server.url, browser, maxMismatch: 0.005 });
      expect(missing.frames[0]).toMatchObject({ ok: false, mismatch: 1, error: 'harness ausente: crie .design/preview/desktop.html' });
    } finally {
      await server.stop();
    }
  });

  it("runs the project's own server, checks, keeps the evidence and stops the server", async () => {
    const wt = join(dir, 'wt');
    prepareDesignDir(wt);
    writeFileSync(join(wt, '.design', 'preview', 'desktop.html'), '<!doctype html><html><body style="margin:0;background:#123"></body></html>');
    writeFileSync(join(wt, '.design', 'reference', 'desktop.png'), PNG.sync.write(png(200, 100, [0x11, 0x22, 0x33])));
    const bundle: DesignBundle = { source: 'images', frames: [{ name: 'desktop', width: 200, height: 100, scale: 1, reference: '.design/reference/desktop.png' }], spec: null, assets: [], sourceDir: null };
    const kit = designKit({ env: process.env, figmaToken: null, figmaTokenEnv: 'X', cacheDir: dir, evidenceDir: join(dir, 'evidence'), browser: 'msedge', maxMismatch: { figma: 0.02, 'claude-design': 0.005, images: 0.02 } });
    const server = `node "${resolve('test/fixtures/static-server.mjs')}" {port}`;
    const result = await kit.check({ worktree: wt, bundle, taskId: 'T-009', round: 0, preview: { command: server, readyTimeoutMs: 30_000 } });
    expect(result).toMatchObject({ ok: true, maxMismatch: 0.02 });
    expect(readFileSync(join(dir, 'evidence', 'T-009', 'rodada-0', 'relatorio.txt'), 'utf8')).toContain('desktop: ok');
    expect(existsSync(join(dir, 'evidence', 'T-009', 'rodada-0', 'desktop-diff.png'))).toBe(true);
  });
});
