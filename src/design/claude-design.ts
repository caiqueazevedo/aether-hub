import { copyFileSync, cpSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import type { Browser } from 'playwright-core';
import { PNG } from 'pngjs';
import { exec } from '../infra/exec.ts';
import { DESIGN_DIR, frameNames, nameForWidth, parseViewport, prepareDesignDir, type DesignBundle, type DesignFrame } from './bundle.ts';
import { FONTS_READY, STILL_CSS } from './browser.ts';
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
async function unpack(ref: string, sourceDir: string): Promise<void> {
  if (!existsSync(ref)) throw new Error(`design nao encontrado: ${ref}`);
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
 * A Claude Design export: its HTML/CSS is the design itself. Rendered by the
 * same engine the implementation will be, at each viewport, the full page
 * becomes the reference; the computed values of its elements become the spec;
 * the source stays next to them for the exact CSS.
 */
export async function intakeClaudeDesign(input: { ref: string; viewports: string[]; worktree: string; browser: Browser }): Promise<DesignBundle> {
  const dir = prepareDesignDir(input.worktree);
  const sourceDir = join(dir, 'source');
  await unpack(input.ref, sourceDir);
  const entry = entryHtml(sourceDir);
  if (!entry) throw new Error(`nenhum HTML no design ${basename(input.ref)}`);

  const sizes = (input.viewports.length ? input.viewports : ['1440x900']).map(parseViewport);
  const names = frameNames(sizes.map((s) => nameForWidth(s.width)));
  const server = await serveStatic(sourceDir);
  const frames: DesignFrame[] = [];
  const sections: string[] = [];
  try {
    for (const [i, size] of sizes.entries()) {
      const page = await input.browser.newPage({ viewport: size, deviceScaleFactor: 1 });
      try {
        const url = `${server.url}/${relative(sourceDir, entry).replace(/\\/g, '/')}`;
        await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
        await page.addStyleTag({ content: STILL_CSS });
        await page.evaluate(FONTS_READY);
        const shot = await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
        const reference = `${DESIGN_DIR}/reference/${names[i]}.png`;
        writeFileSync(join(input.worktree, reference), shot);
        const { height } = PNG.sync.read(shot);
        frames.push({ name: names[i], width: size.width, height, scale: 1, reference });
        sections.push(`## ${names[i]} — ${size.width}×${height} (referencia: ${reference})\n\n${await domSpec(page)}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await server.stop();
  }

  const source = `${DESIGN_DIR}/source`;
  const spec = `${DESIGN_DIR}/spec.md`;
  writeFileSync(
    join(input.worktree, spec),
    `# Design (Claude Design)\n\nCodigo original: ${source}/${relative(sourceDir, entry).replace(/\\/g, '/')} — os valores exatos estao no CSS dele.\nPosicoes em px a partir do canto superior esquerdo da pagina.\n\n${sections.join('\n\n')}\n`,
  );
  const assets = walk(sourceDir)
    .filter((f) => ASSET.test(f))
    .map((f) => `${source}/${relative(sourceDir, f).replace(/\\/g, '/')}`);
  return { source: 'claude-design', frames, spec, assets, sourceDir: source };
}
