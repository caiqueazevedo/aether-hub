import type { DesignUpload } from '../shared/types';

// Design files the owner attaches to a request. Each upload gets its own
// folder in R2 (`uploads/<uuid>/`); the team downloads it by the reference the
// request keeps: the file itself when one file came, the folder otherwise.

export const MAX_FILES = 50;
export const MAX_BYTES = 50 * 1024 * 1024;

const TYPES: Record<string, string> = {
  zip: 'application/zip',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  // What a design folder exported from Claude Design brings along.
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

export const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

/** A path inside the upload, or null when it would leave it (absolute, `..`, a drive, odd characters). */
export function cleanPath(raw: string): string | null {
  const path = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = path.split('/');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  if (parts.some((p) => !p || p === '.' || p === '..' || /[:*?"<>|\u0000-\u001f]/.test(p))) return null;
  return parts.join('/');
}

/** A folder picked in the browser arrives as `folder/...`: the folder itself is the upload, so its name goes. */
export function stripCommonRoot(paths: string[]): { paths: string[]; root: string | null } {
  const first = paths[0]?.split('/')[0];
  if (!first || paths.some((p) => p.split('/').length < 2 || p.split('/')[0] !== first)) return { paths, root: null };
  return { paths: paths.map((p) => p.slice(first.length + 1)), root: first };
}

export type UploadPlan =
  | { ok: true; files: { key: string; file: File; type: string }[]; upload: DesignUpload }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Checks an upload and decides where each file goes, before anything is
 * written: one bad name refuses the whole upload rather than keeping half a
 * design.
 */
export function planUpload(files: File[], relativePaths: string[], id: string): UploadPlan {
  if (!files.length) return { ok: false, status: 400, error: 'nenhum arquivo enviado' };
  if (files.length > MAX_FILES) return { ok: false, status: 400, error: `no maximo ${MAX_FILES} arquivos por envio; compacte a pasta em um .zip` };
  const bytes = files.reduce((n, f) => n + f.size, 0);
  if (bytes > MAX_BYTES) return { ok: false, status: 413, error: `no maximo ${MAX_BYTES / 1024 / 1024} MB por envio` };

  const cleaned: string[] = [];
  for (const [i, file] of files.entries()) {
    const path = cleanPath(relativePaths[i] || file.name);
    if (!path) return { ok: false, status: 400, error: `nome de arquivo invalido: ${relativePaths[i] || file.name}` };
    if (!TYPES[extensionOf(path)]) return { ok: false, status: 400, error: `tipo nao aceito: ${path} (zip, html, imagens, e css/js/fontes de uma pasta exportada)` };
    cleaned.push(path);
  }
  const { paths, root } = stripCommonRoot(cleaned);
  if (new Set(paths).size !== paths.length) return { ok: false, status: 400, error: 'dois arquivos com o mesmo nome no envio' };

  // One loose file is referenced by itself; anything else is a folder the team downloads whole.
  const single = files.length === 1 && root === null;
  const ref = single ? `hub:uploads/${id}/${paths[0]}` : `hub:uploads/${id}/`;
  const label = single ? paths[0] : (root ?? 'arquivos enviados');
  return {
    ok: true,
    files: files.map((file, i) => ({ key: `uploads/${id}/${paths[i]}`, file, type: TYPES[extensionOf(paths[i])] })),
    upload: { ref, label, files: files.length, bytes },
  };
}
