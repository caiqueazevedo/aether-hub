import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pixelmatch from 'pixelmatch';
import type { Browser } from 'playwright-core';
import { PNG } from 'pngjs';
import { DESIGN_DIR, hashOf, type Acceptance, type DesignBundle, type DesignFrame } from './bundle.ts';
import { beforeCapture, settleCapture } from './browser.ts';

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Differing pixels inside the region, and their share of its area. */
  pixels: number;
  share: number;
}

export interface FrameCheck {
  name: string;
  ok: boolean;
  /** Share of differing pixels, 0–1; 1 when the harness is missing or did not render. */
  mismatch: number;
  /** Device pixels. */
  reference: { width: number; height: number };
  actual: { width: number; height: number } | null;
  regions: Region[];
  /** Worktree-relative images for the Front-end to read. */
  images: { actual: string; diff: string; crops: string[] } | null;
  error: string | null;
  /** Set when the frame passes only because the Caique accepted its difference. */
  accepted?: Acceptance;
}

export interface VisualResult {
  ok: boolean;
  maxMismatch: number;
  frames: FrameCheck[];
}

const CELL = 32;
/** A grid cell is part of a region when at least this share of its pixels differ. */
const HOT_CELL = 0.02;
const MAGENTA = [255, 0, 255, 255];

/** `png` on a `width`×`height` canvas; what it does not cover is magenta, so a missing area counts as different. */
function onCanvas(png: PNG, width: number, height: number): Buffer {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) out.set(MAGENTA, i * 4);
  for (let y = 0; y < png.height; y++) png.data.copy(out, y * width * 4, y * png.width * 4, (y + 1) * png.width * 4);
  return out;
}

function crop(data: Buffer, canvasWidth: number, box: { x: number; y: number; width: number; height: number }): PNG {
  const png = new PNG({ width: box.width, height: box.height });
  for (let y = 0; y < box.height; y++) {
    const start = ((box.y + y) * canvasWidth + box.x) * 4;
    data.copy(png.data, y * box.width * 4, start, start + box.width * 4);
  }
  return png;
}

/** Where the differences are: hot grid cells joined into rectangles, the biggest first. */
export function hotRegions(mask: Buffer, width: number, height: number, limit = 5): Region[] {
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const counts = new Array<number>(cols * rows).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // pixelmatch's diff colour in mask mode; anti-aliasing is drawn yellow and not counted.
      if (mask[i] === 255 && mask[i + 1] === 0 && mask[i + 2] === 0 && mask[i + 3] > 0) counts[Math.floor(y / CELL) * cols + Math.floor(x / CELL)]++;
    }
  }
  const hot = counts.map((c) => c >= CELL * CELL * HOT_CELL);
  const seen = new Array<boolean>(cols * rows).fill(false);
  const regions: Region[] = [];
  for (let start = 0; start < hot.length; start++) {
    if (!hot[start] || seen[start]) continue;
    let [x0, y0, x1, y1, pixels] = [cols, rows, 0, 0, 0];
    const stack = [start];
    seen[start] = true;
    while (stack.length) {
      const cell = stack.pop()!;
      const cx = cell % cols;
      const cy = Math.floor(cell / cols);
      [x0, y0, x1, y1] = [Math.min(x0, cx), Math.min(y0, cy), Math.max(x1, cx), Math.max(y1, cy)];
      pixels += counts[cell];
      for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
        const n = ny * cols + nx;
        if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && hot[n] && !seen[n]) {
          seen[n] = true;
          stack.push(n);
        }
      }
    }
    const x = x0 * CELL;
    const y = y0 * CELL;
    const w = Math.min(width, (x1 + 1) * CELL) - x;
    const h = Math.min(height, (y1 + 1) * CELL) - y;
    regions.push({ x, y, width: w, height: h, pixels, share: pixels / (w * h) });
  }
  return regions.sort((a, b) => b.pixels - a.pixels).slice(0, limit);
}

export interface Comparison {
  mismatch: number;
  width: number;
  height: number;
  regions: Region[];
  diff: PNG;
  crops: { reference: PNG; actual: PNG }[];
}

/**
 * Pixel difference between the reference and the implementation. Anti-aliasing
 * is not counted (fonts are drawn with it); a size difference is — the
 * uncovered area is magenta on one side.
 */
export function comparePng(reference: PNG, actual: PNG): Comparison {
  const width = Math.max(reference.width, actual.width);
  const height = Math.max(reference.height, actual.height);
  const a = onCanvas(reference, width, height);
  const b = onCanvas(actual, width, height);
  const mask = Buffer.alloc(width * height * 4);
  const count = pixelmatch(a, b, mask, width, height, { threshold: 0.1, includeAA: false, diffMask: true });
  const diff = new PNG({ width, height });
  pixelmatch(a, b, diff.data, width, height, { threshold: 0.1, includeAA: false, alpha: 0.2 });
  const regions = hotRegions(mask, width, height);
  const crops = regions.slice(0, 3).map((r) => {
    const pad = 16;
    const box = { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: 0, height: 0 };
    box.width = Math.min(width, r.x + r.width + pad) - box.x;
    box.height = Math.min(height, r.y + r.height + pad) - box.y;
    return { reference: crop(a, width, box), actual: crop(b, width, box) };
  });
  return { mismatch: count / (width * height), width, height, regions, diff, crops };
}

const pct = (share: number) => `${(share * 100).toFixed(2)}%`;

/** Renders one harness and compares it with its reference; every image lands in `.design/check`. */
async function checkFrame(worktree: string, frame: DesignFrame, url: string, browser: Browser, maxMismatch: number): Promise<FrameCheck> {
  // The bytes compared are the bytes pinned: the dev server runs the project's code, which could rewrite the file meanwhile.
  const buffer = readFileSync(join(worktree, frame.reference));
  if (frame.sha256 && hashOf(buffer) !== frame.sha256) throw new Error(`referencia do design alterada: ${frame.name}`);
  const reference = PNG.sync.read(buffer);
  const base = { name: frame.name, reference: { width: reference.width, height: reference.height } };
  const harness = `${DESIGN_DIR}/preview/${frame.name}.html`;
  if (!existsSync(join(worktree, harness))) {
    return { ...base, ok: false, mismatch: 1, actual: null, regions: [], images: null, error: `harness ausente: crie ${harness}` };
  }

  const page = await browser.newPage({ viewport: { width: frame.width, height: frame.height }, deviceScaleFactor: frame.scale });
  // The harness renders the app. The target itself, the design's pages and its assets are off limits; the prototype's data scripts are not.
  await page.route(`**/${DESIGN_DIR}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const open = path.includes(`/${DESIGN_DIR}/preview/`) || (path.includes(`/${DESIGN_DIR}/source/`) && path.endsWith('.js'));
    return open ? route.continue() : route.abort();
  });
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(err.message.split('\n')[0]));
  page.on('console', (msg) => {
    // The browser asks for a favicon on its own; its 404 says nothing about the harness.
    if (msg.type() === 'error' && !/\/favicon\.ico$/.test(msg.location().url)) problems.push(msg.text().split('\n')[0]);
  });
  try {
    // The same conditions the reference was captured under: reduced motion, the clock paused at CAPTURE_TIME.
    await beforeCapture(page);
    const res = await page.goto(`${url}/${harness}`, { waitUntil: 'networkidle', timeout: 60_000 });
    if (!res || res.status() >= 400) return { ...base, ok: false, mismatch: 1, actual: null, regions: [], images: null, error: `${harness} respondeu ${res?.status() ?? 'nada'}` };
    await settleCapture(page);
    const shot = PNG.sync.read(await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }));
    const cmp = comparePng(reference, shot);
    const check = (file: string) => `${DESIGN_DIR}/check/${frame.name}-${file}.png`;
    const images = { actual: check('actual'), diff: check('diff'), crops: [] as string[] };
    writeFileSync(join(worktree, images.actual), PNG.sync.write(shot));
    writeFileSync(join(worktree, images.diff), PNG.sync.write(cmp.diff));
    cmp.crops.forEach((c, i) => {
      for (const [side, png] of [['ref', c.reference], ['act', c.actual]] as const) {
        const file = check(`r${i + 1}-${side}`);
        writeFileSync(join(worktree, file), PNG.sync.write(png));
        images.crops.push(file);
      }
    });
    const sameSize = shot.width === reference.width && shot.height === reference.height;
    return {
      ...base,
      // A page with errors is not a pass, however close its pixels: a dev server overlay can hide anything.
      ok: sameSize && cmp.mismatch <= maxMismatch && problems.length === 0,
      mismatch: cmp.mismatch,
      actual: { width: shot.width, height: shot.height },
      regions: cmp.regions,
      images,
      error: problems.length ? `erros na pagina: ${[...new Set(problems)].slice(0, 3).join(' | ')}` : null,
    };
  } finally {
    await page.close();
  }
}

/** Every frame of the bundle against its harness, served at `url`. */
export async function checkFrames(input: { worktree: string; bundle: DesignBundle; url: string; browser: Browser; maxMismatch: number }): Promise<VisualResult> {
  const frames: FrameCheck[] = [];
  for (const frame of input.bundle.frames) frames.push(await checkFrame(input.worktree, frame, input.url, input.browser, input.maxMismatch));
  return { ok: frames.every((f) => f.ok), maxMismatch: input.maxMismatch, frames };
}

/**
 * A screen whose difference the Caique accepted passes while it stays within
 * what he accepted and renders without errors; a screen that gets worse fails
 * again. The rest are as measured.
 */
export function withAccepted(result: VisualResult, frames: DesignFrame[]): VisualResult {
  const checked = result.frames.map((f) => {
    const accepted = frames.find((x) => x.name === f.name)?.accepted;
    return accepted && !f.ok && !f.error && f.mismatch <= accepted.maxMismatch ? { ...f, ok: true, accepted } : f;
  });
  return { ...result, ok: checked.every((f) => f.ok), frames: checked };
}

/** The same numbers for the Front-end, the hub and the PR. */
export function visualReport(result: VisualResult, frames: DesignFrame[]): string {
  return result.frames
    .map((f) => {
      const frame = frames.find((x) => x.name === f.name);
      const verdict = !f.ok ? 'reprovado' : f.accepted ? `aceito pelo Caique ate ${pct(f.accepted.maxMismatch)}` : 'ok';
      const lines = [`${f.name}: ${verdict} · ${pct(f.mismatch)} diferente (limite ${pct(result.maxMismatch)})`];
      if (f.accepted) lines.push(`  motivo do aceite: ${f.accepted.reason}`);
      if (f.error) lines.push(`  ${f.error}`);
      if (f.actual && (f.actual.width !== f.reference.width || f.actual.height !== f.reference.height)) {
        const s = frame?.scale ?? 1;
        const dh = Math.round((f.actual.height - f.reference.height) / s);
        const dw = Math.round((f.actual.width - f.reference.width) / s);
        lines.push(`  tamanho ${f.actual.width / s}×${f.actual.height / s}, a referencia tem ${f.reference.width / s}×${f.reference.height / s} (largura ${dw >= 0 ? '+' : ''}${dw}, altura ${dh >= 0 ? '+' : ''}${dh})`);
      }
      f.regions.forEach((r, i) => {
        const s = frame?.scale ?? 1;
        const crops = f.images?.crops.slice(i * 2, i * 2 + 2) ?? [];
        const where = `x ${Math.round(r.x / s)}, y ${Math.round(r.y / s)}, ${Math.round(r.width / s)}×${Math.round(r.height / s)}`;
        lines.push(`  ${i + 1}. ${where}: ${pct(r.share)} da area diferente${crops.length ? ` → ${crops.join(' × ')}` : ''}`);
      });
      if (f.images) lines.push(`  imagens: referencia ${frame?.reference ?? ''} · implementacao ${f.images.actual} · diferenca ${f.images.diff}`);
      return lines.join('\n');
    })
    .join('\n');
}

/** The worst frame: what the loop control watches round after round. An accepted difference is not something to close in on. */
export const worstMismatch = (result: VisualResult | null) => (result ? Math.max(0, ...result.frames.filter((f) => !f.accepted).map((f) => f.mismatch)) : null);
