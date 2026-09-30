import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { PNG } from 'pngjs';
import { DESIGN_DIR, frameNames, prepareDesignDir, type DesignBundle, type DesignFrame } from './bundle.ts';

/**
 * Screens exported as images from any tool: each PNG at the top of the folder
 * is a screen, and `@2x` in its name gives its scale; everything under
 * `assets/` (icons, pictures) is an asset. No spec: the image is the design.
 */
export function intakeImages(input: { ref: string; worktree: string }): DesignBundle {
  if (!existsSync(input.ref) || !statSync(input.ref).isDirectory()) throw new Error(`pasta de design nao encontrada: ${input.ref}`);
  const dir = prepareDesignDir(input.worktree);
  const pngs = readdirSync(input.ref)
    .filter((f) => extname(f).toLowerCase() === '.png')
    .sort();
  if (!pngs.length) throw new Error(`nenhum PNG em ${input.ref}: exporte cada tela como PNG na raiz da pasta`);

  const scales = pngs.map((f) => Number(/@(\d)x\.png$/i.exec(f)?.[1] ?? 1));
  const names = frameNames(pngs.map((f) => basename(f, extname(f)).replace(/@\dx$/i, '')));
  const frames: DesignFrame[] = pngs.map((file, i) => {
    const reference = `${DESIGN_DIR}/reference/${names[i]}.png`;
    copyFileSync(join(input.ref, file), join(input.worktree, reference));
    const png = PNG.sync.read(readFileSync(join(input.ref, file)));
    return { name: names[i], width: Math.round(png.width / scales[i]), height: Math.round(png.height / scales[i]), scale: scales[i], reference };
  });

  const assets: string[] = [];
  const assetDir = join(input.ref, 'assets');
  if (existsSync(assetDir)) {
    for (const file of readdirSync(assetDir).filter((f) => statSync(join(assetDir, f)).isFile())) {
      copyFileSync(join(assetDir, file), join(dir, 'assets', file));
      assets.push(`${DESIGN_DIR}/assets/${file}`);
    }
  }
  return { source: 'images', frames, spec: null, assets, sourceDir: null };
}
