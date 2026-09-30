import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { PNG } from 'pngjs';
import { exec } from '../infra/exec.ts';
import { DESIGN_DIR, frameNames, nameForWidth, parseViewport, prepareDesignDir, type DesignBundle, type DesignFrame } from './bundle.ts';
import { beforeCapture, CAPTURE_TIME_TEXT, settleCapture } from './browser.ts';
import { domSpec } from './dom-spec.ts';
import { serveStatic } from './preview.ts';

const ASSET = /\.(svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf)$/i;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** The page to render: `index.html` at the top, else the shallowest HTML file. */
export function entryHtml(dir: string): string | null {
  const html = walk(dir)
    .filter((f) => /\.html?$/i.test(f))
    .sort((a, b) => relative(dir, a).split(/[\\/]/).length - relative(dir, b).split(/[\\/]/).length || a.localeCompare(b));
  return html.find((f) => basename(f).toLowerCase() === 'index.html' && relative(dir, f).split(/[\\/]/).length === 1) ?? html[0] ?? null;
}

/** Puts the export (a .zip, a standalone .html or a folder) in `.design/source`. */
async function unpack(given: string, destination: string): Promise<void> {
  // Absolute, both: tar runs inside the destination folder, where a relative path would point elsewhere.
  const ref = resolve(given);
  const sourceDir = resolve(destination);
  if (!existsSync(ref)) throw new Error(`design nao encontrado: ${given}`);
  if (statSync(ref).isDirectory()) {
    cpSync(ref, sourceDir, { recursive: true });
    return;
  }
  const ext = extname(ref).toLowerCase();
  if (ext === '.zip') {
    // Windows' own tar (bsdtar) reads zip files; the GNU tar Git puts on the PATH does not, so it is named by path.
    const tar = process.platform === 'win32' ? `"${join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')}"` : 'tar';
    const r = await exec(`${tar} -xf "${ref}" -C "${sourceDir}"`, { cwd: sourceDir, timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`nao consegui abrir ${basename(ref)}: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
    return;
  }
  if (ext === '.html' || ext === '.htm') {
    copyFileSync(ref, join(sourceDir, basename(ref)));
    return;
  }
  throw new Error(`formato de design nao suportado: ${basename(ref)} (use o .zip ou o .html exportado do Claude Design)`);
}

/**
 * A handoff prototype: `ui_kits/<name>/index.html`, which may choose its
 * screen from a localStorage route (`{"view":"home"}`, `{"view":"segment","slug":…}`).
 * What it reads, and which views it knows, are read from its own code.
 */
export function findKit(sourceDir: string): { entry: string; storageKey: string | null; defaultRoute: { view: string } | null; views: string[] } | null {
  const entry = walk(sourceDir).find((f) => /[\\/]ui_kits[\\/][^\\/]+[\\/]index\.html?$/i.test(f));
  if (!entry) return null;
  const html = readFileSync(entry, 'utf8');
  const route = /localStorage\.getItem\(\s*['"]([\w.:-]+)['"]\s*\)\s*\|\|\s*'(\{[^']*\})'/.exec(html);
  let defaultRoute: { view: string } | null;
  try {
    defaultRoute = route ? (JSON.parse(route[2]) as { view: string }) : null;
  } catch {
    defaultRoute = null;
  }
  const views = [...new Set([...html.matchAll(/route\.view\s*===\s*['"]([\w-]+)['"]/g)].map((m) => m[1]))];
  return { entry, storageKey: route?.[1] ?? null, defaultRoute, views };
}

// Runs in the page: the first slug of each list in the prototype's `window.*_DATA` (segments, agents…).
const FIRST_SLUGS = `(() => {
  const out = {};
  for (const key of Object.keys(window)) {
    if (!/_DATA$/.test(key)) continue;
    const data = window[key];
    if (!data || typeof data !== 'object') continue;
    for (const [name, list] of Object.entries(data)) {
      if (Array.isArray(list) && list[0] && typeof list[0].slug === 'string') out[name] = list[0].slug;
    }
  }
  return out;
})()`;

interface Screen {
  name: string;
  /** localStorage the page starts with; empty for the page's own default. */
  storage: Record<string, string>;
  route: string | null;
}

/**
 * A Claude Design export: its HTML/CSS is the design itself. Rendered by the
 * same engine the implementation will be, under the same capture conditions
 * (reduced motion, clock at CAPTURE_TIME), each screen at each viewport
 * becomes a reference and its computed values the spec; the source stays
 * next to them for the exact CSS. A handoff prototype is rendered once per
 * screen it routes to; its README comes first in the spec.
 */
export async function intakeClaudeDesign(input: { ref: string; viewports: string[]; worktree: string; browser: Browser }): Promise<DesignBundle> {
  const dir = prepareDesignDir(input.worktree);
  const sourceDir = join(dir, 'source');
  await unpack(input.ref, sourceDir);
  const kit = findKit(sourceDir);
  const entry = kit?.entry ?? entryHtml(sourceDir);
  if (!entry) throw new Error(`nenhum HTML no design ${basename(input.ref)}`);
  const rel = (f: string) => relative(sourceDir, f).replace(/\\/g, '/');
  const source = `${DESIGN_DIR}/source`;

  const sizes = (input.viewports.length ? input.viewports : ['1440x900']).map(parseViewport);
  const server = await serveStatic(sourceDir);
  const url = `${server.url}/${rel(entry)}`;
  const notes: string[] = [];
  const shoot = async (screen: Screen, size: { width: number; height: number }) => {
    const page = await input.browser.newPage({ viewport: size, deviceScaleFactor: 1 });
    try {
      await beforeCapture(page, screen.storage);
      await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
      await settleCapture(page);
      return { page, shot: await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }) };
    } catch (err) {
      await page.close();
      throw err;
    }
  };

  // The screens: the page as it opens and, for a prototype, every view its router knows, on the first item of its data.
  const screens: Screen[] = [{ name: kit?.defaultRoute?.view ?? 'tela', storage: {}, route: null }];
  if (kit?.storageKey && kit.defaultRoute) {
    const first = await shoot(screens[0], sizes[0]);
    const slugs = (await first.page.evaluate(FIRST_SLUGS)) as Record<string, string>;
    await first.page.close();
    for (const view of kit.views.filter((v) => v !== kit.defaultRoute!.view)) {
      const slug = slugs[`${view}s`];
      if (!slug) {
        notes.push(`The prototype also has a "${view}" view, not captured: no ${view}s list in its data to open one.`);
        continue;
      }
      const route = JSON.stringify({ view, slug });
      screens.push({ name: `${view}-${slug}`, storage: { [kit.storageKey]: route }, route });
    }
  }

  const frames: DesignFrame[] = [];
  const sections: string[] = [];
  try {
    // One page: named by width (desktop, mobile…). A prototype's screens: by screen, and width only when there are several.
    const nameOf = (s: Screen, width: number) =>
      screens.length === 1 ? nameForWidth(width) : sizes.length > 1 ? `${s.name}-${nameForWidth(width)}` : s.name;
    const names = frameNames(screens.flatMap((s) => sizes.map((size) => nameOf(s, size.width))));
    let n = 0;
    for (const screen of screens) {
      for (const size of sizes) {
        const name = names[n++];
        const { page, shot } = await shoot(screen, size);
        try {
          const reference = `${DESIGN_DIR}/reference/${name}.png`;
          writeFileSync(join(input.worktree, reference), shot);
          const { height } = PNG.sync.read(shot);
          frames.push({ name, width: size.width, height, scale: 1, reference });
          const where = screen.route ? `rota ${screen.route}` : 'como abre';
          sections.push(`## ${name} — ${size.width}×${height}, ${where} (referencia: ${reference})\n\n${await domSpec(page)}`);
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await server.stop();
  }

  const readme = walk(sourceDir).find((f) => /(^|[\\/])README\.md$/i.test(f) && !/[\\/]ui_kits[\\/]/i.test(f));
  const moodboards = walk(sourceDir).filter((f) => /[\\/]references[\\/][^\\/]+\.(png|jpe?g|webp)$/i.test(f));
  const spec = `${DESIGN_DIR}/spec.md`;
  const header = [
    '# Design (Claude Design)',
    readme ? `Leia primeiro o README do pacote: ${source}/${rel(readme)} — ele traz os valores finais (tokens, medidas, movimento).` : '',
    `Codigo original: ${source}/${rel(entry)} — os valores exatos estao no CSS e no JSX dele.`,
    moodboards.length ? `Referencias de estilo (nao sao alvo de pixel): ${moodboards.map((f) => `${source}/${rel(f)}`).join(', ')}.` : '',
    `Capturas com prefers-reduced-motion: reduce e relogio parado em ${CAPTURE_TIME_TEXT}. Posicoes em px a partir do canto superior esquerdo da pagina.`,
  ].filter(Boolean);
  writeFileSync(join(input.worktree, spec), `${header.join('\n\n')}\n\n${sections.join('\n\n')}\n`);

  if (kit && screens.length > 1) {
    const data = walk(dirname(kit.entry)).find((f) => /(^|[\\/])data\.js$/i.test(f));
    notes.unshift(
      `The screens are routes of the prototype ${source}/${rel(kit.entry)} (${screens.map((s) => `${s.name}: ${s.route ?? 'as it opens'}`).join('; ')}), rendered with its fake data${data ? ` from ${source}/${rel(data)}` : ''}. Each harness mounts the real app at the equivalent route with that same data: mock the app's API (fetch) and socket inside the harness module.`,
    );
  }
  const assets = walk(sourceDir)
    .filter((f) => ASSET.test(f))
    .map((f) => `${source}/${rel(f)}`);
  return { source: 'claude-design', frames, spec, assets, sourceDir: source, notes };
}
