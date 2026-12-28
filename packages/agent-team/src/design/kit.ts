import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { DesignBundle, DesignSource } from './bundle.ts';
import { launchBrowser } from './browser.ts';
import { intakeClaudeDesign } from './claude-design.ts';
import { FigmaApi, intakeFigma, isFigmaUrl } from './figma.ts';
import { intakeImages } from './images.ts';
import { startPreview } from './preview.ts';
import { checkFrames, visualReport, type VisualResult } from './visual.ts';

/** What run-task needs from the design side; tests replace it. */
export interface DesignKit {
  /** Builds `.design/` in the worktree from the task's references. */
  prepare(input: { refs: string[]; viewports: string[]; worktree: string }): Promise<DesignBundle>;
  /** Serves the project, renders each harness and compares it with its reference. */
  check(input: { worktree: string; bundle: DesignBundle; taskId: string; round: number; preview: Preview | null }): Promise<VisualResult>;
}

/** A project's dev server: `{port}` in the command is replaced by a free port. */
export interface Preview {
  command: string;
  readyTimeoutMs: number;
}

/** Where a reference comes from, by its shape; a folder with HTML is a Claude Design export. */
export function sourceOf(ref: string): DesignSource {
  if (isFigmaUrl(ref)) return 'figma';
  if (/^https?:\/\//i.test(ref)) {
    throw new Error(`link de design nao suportado: ${ref}. Do Claude Design, use Export → Download as .zip (ou standalone HTML) e aponte o arquivo`);
  }
  if (!existsSync(ref)) throw new Error(`design nao encontrado: ${ref}`);
  if (statSync(ref).isDirectory()) return readdirSync(ref).some((f) => /\.html?$/i.test(f)) ? 'claude-design' : 'images';
  if (['.zip', '.html', '.htm'].includes(extname(ref).toLowerCase())) return 'claude-design';
  throw new Error(`design nao reconhecido: ${basename(ref)} (link do Figma, .zip ou .html do Claude Design, ou pasta de PNGs)`);
}

export interface KitOptions {
  /** Sandboxed: the preview server runs the agents' code. */
  env: NodeJS.ProcessEnv;
  figmaToken: string | null;
  figmaTokenEnv: string;
  cacheDir: string;
  /** Where each round's images are kept after the worktree is gone: `<dir>/<task>/rodada-<n>/`. */
  evidenceDir: string;
  browser: string;
  maxMismatch: Record<DesignSource, number>;
  fetch?: typeof fetch;
  /** Turns a `hub:` reference (a file the owner uploaded) into a local path; without a hub there are none. */
  resolve?: (ref: string) => Promise<string>;
}

function keepEvidence(worktree: string, result: VisualResult, bundle: DesignBundle, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const files = [...bundle.frames.map((f) => f.reference), ...result.frames.flatMap((f) => (f.images ? [f.images.actual, f.images.diff, ...f.images.crops] : []))];
  for (const file of files) if (existsSync(join(worktree, file))) copyFileSync(join(worktree, file), join(dir, basename(file)));
  writeFileSync(join(dir, 'relatorio.txt'), `${visualReport(result, bundle.frames)}\n`);
}

export function designKit(opts: KitOptions): DesignKit {
  return {
    async prepare({ refs: given, viewports, worktree }) {
      // An uploaded design is fetched first; from then on it is a local .zip, .html or folder like any other.
      const refs = await Promise.all(
        given.map((ref) => {
          if (!ref.startsWith('hub:')) return ref;
          if (!opts.resolve) throw new Error(`o design ${ref} foi enviado ao hub, e esta execucao nao tem hub`);
          return opts.resolve(ref);
        }),
      );
      const sources = [...new Set(refs.map(sourceOf))];
      if (sources.length > 1) throw new Error('um design por tarefa: nao misture Figma, Claude Design e pasta de imagens');
      if (sources[0] === 'figma') {
        if (!opts.figmaToken) throw new Error(`defina ${opts.figmaTokenEnv} com um token pessoal do Figma (escopo file_content:read)`);
        return intakeFigma({ refs, worktree, api: new FigmaApi(opts.figmaToken, opts.fetch), cacheDir: opts.cacheDir });
      }
      if (refs.length > 1) throw new Error(`${sources[0] === 'images' ? 'uma pasta de imagens' : 'um export do Claude Design'} por tarefa; as telas vao dentro dele`);
      if (sources[0] === 'images') return intakeImages({ ref: refs[0], worktree });
      const browser = await launchBrowser(opts.browser);
      try {
        return await intakeClaudeDesign({ ref: refs[0], viewports, worktree, browser });
      } finally {
        await browser.close();
      }
    },

    async check({ worktree, bundle, taskId, round, preview }) {
      if (!preview) throw new Error('o projeto nao tem preview configurado (preview.command em team.config.ts)');
      const server = await startPreview(preview.command, worktree, opts.env, preview.readyTimeoutMs);
      try {
        const browser = await launchBrowser(opts.browser);
        try {
          const result = await checkFrames({ worktree, bundle, url: server.url, browser, maxMismatch: opts.maxMismatch[bundle.source] });
          keepEvidence(worktree, result, bundle, join(opts.evidenceDir, taskId, `rodada-${round}`));
          return result;
        } finally {
          await browser.close();
        }
      } finally {
        await server.stop();
      }
    },
  };
}
