import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { slugify } from '../infra/git.ts';

export type DesignSource = 'figma' | 'claude-design' | 'images';

/** One screen of the design: what the implementation is compared against. */
export interface DesignFrame {
  /** File-safe; the harness the Front-end writes is `.design/preview/<name>.html`. */
  name: string;
  /** CSS pixels: the viewport the harness is rendered in. */
  width: number;
  height: number;
  /** Device pixel ratio of the reference image (an `@2x` export is 2). */
  scale: number;
  /** Worktree-relative path of the reference PNG. */
  reference: string;
  /** Of the reference as the intake wrote it: the target of the pixel check must not move. */
  sha256?: string;
  /** A difference the Caique accepted on this screen, up to this share, and why (data the app does not have yet, say). */
  accepted?: Acceptance;
}

export interface Acceptance {
  maxMismatch: number;
  reason: string;
}

export interface DesignBundle {
  source: DesignSource;
  frames: DesignFrame[];
  /** Worktree-relative paths. The spec is null when only images came in. */
  spec: string | null;
  assets: string[];
  /** The design's own HTML/CSS (Claude Design): the exact values, straight from the source. */
  sourceDir: string | null;
  /** What the Front-end must know about how the screens were captured (a prototype's routes and data). */
  notes?: string[];
}

/** Inside the worktree, where the agent may read it; never committed. */
export const DESIGN_DIR = '.design';

/**
 * Creates `<worktree>/.design` with a `.gitignore` of `*` inside it: git
 * ignores the whole folder, that file included, so the bundle, the harness
 * and the check images never reach a commit — and the repo's own ignore
 * files stay untouched.
 */
export function prepareDesignDir(worktree: string): string {
  const dir = join(worktree, DESIGN_DIR);
  for (const sub of ['reference', 'assets', 'preview', 'check', 'source']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '*\n');
  return dir;
}

export const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Records each reference's hash, for the frames that have none yet. `.design/`
 * is gitignored, so the audit after each run cannot see a write there, and a
 * test script could overwrite a reference ("update the snapshot") to pass.
 */
export function pinReferences(bundle: DesignBundle, worktree: string): DesignBundle {
  return { ...bundle, frames: bundle.frames.map((f) => (f.sha256 ? f : { ...f, sha256: hashOf(readFileSync(join(worktree, f.reference))) })) };
}

/** The frames whose reference is gone, unpinned, or no longer what was pinned: none of them can be checked against. */
export function movedReferences(bundle: DesignBundle, worktree: string): string[] {
  return bundle.frames
    .filter((f) => {
      const file = join(worktree, f.reference);
      return !f.sha256 || !existsSync(file) || hashOf(readFileSync(file)) !== f.sha256;
    })
    .map((f) => f.name);
}

/** Names for the frames, file-safe and unique in order: desktop, desktop-2… */
export function frameNames(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((r) => {
    const base = slugify(r, 40) || 'tela';
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}

/** `1440x900` → sizes; a malformed entry is the task author's mistake and says so. */
export function parseViewport(text: string): { width: number; height: number } {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(text.trim());
  if (!m) throw new Error(`viewport invalido "${text}": use LARGURAxALTURA, como 1440x900`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** desktop, tablet or mobile by width: the names people use for the frames. */
export function nameForWidth(width: number): string {
  return width >= 1024 ? 'desktop' : width >= 600 ? 'tablet' : 'mobile';
}
