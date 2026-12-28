import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { slugify } from '../infra/git.ts';
import { DESIGN_DIR, frameNames, prepareDesignDir, type DesignBundle, type DesignFrame } from './bundle.ts';

export interface FigmaRef {
  fileKey: string;
  /** API form, `12:34`. */
  nodeId: string;
}

/** The frame link Figma copies (`/design/<key>/…?node-id=12-34`; also `/file/` and `/proto/`). */
export function parseFigmaUrl(url: string): FigmaRef {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`link do Figma invalido: ${url}`);
  }
  const key = /^\/(?:design|file|proto)\/([A-Za-z0-9]+)/.exec(u.pathname)?.[1];
  const node = u.searchParams.get('node-id');
  if (!/(^|\.)figma\.com$/.test(u.hostname) || !key || !node) {
    throw new Error(`link do Figma sem arquivo ou sem frame: ${url} (no Figma: botao direito no frame → Copy link to selection)`);
  }
  return { fileKey: key, nodeId: node.replaceAll('-', ':') };
}

export const isFigmaUrl = (ref: string) => /^https?:\/\/([\w-]+\.)?figma\.com\//i.test(ref);

interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Paint {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: Color;
  gradientStops?: { color: Color; position: number }[];
  imageRef?: string;
}

interface Effect {
  type: string;
  visible?: boolean;
  radius: number;
  color?: Color;
  offset?: { x: number; y: number };
  spread?: number;
}

interface TypeStyle {
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeightPx?: number;
  letterSpacing?: number;
  textAlignHorizontal?: string;
  textCase?: string;
  textDecoration?: string;
  italic?: boolean;
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  children?: FigmaNode[];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null;
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  strokeAlign?: string;
  individualStrokeWeights?: { top: number; right: number; bottom: number; left: number };
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  effects?: Effect[];
  opacity?: number;
  layoutMode?: string;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  itemSpacing?: number;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  layoutWrap?: string;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  characters?: string;
  style?: TypeStyle;
  componentId?: string;
  styles?: Record<string, string>;
}

export interface NodesResponse {
  version?: string;
  nodes: Record<string, { document: FigmaNode; components?: Record<string, { name: string }>; styles?: Record<string, { name: string }> } | null>;
}

type Fetch = typeof fetch;

/**
 * The few REST endpoints the intake needs. Errors come back in words the
 * Caique can act on: the token's scope, a wrong link, the monthly limit of a
 * View or Collab seat.
 */
export class FigmaApi {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async get<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(`https://api.figma.com${path}`, { headers: { 'X-Figma-Token': this.token } });
    if (res.status === 429) {
      const wait = res.headers.get('retry-after');
      throw new Error(`limite de chamadas da API do Figma atingido${wait ? ` (tente de novo em ${wait} s)` : ''}; assentos View e Collab tem 20 por mes`);
    }
    if (res.status === 403) throw new Error('o token do Figma nao tem acesso a este arquivo (escopo file_content:read e acesso ao arquivo)');
    if (res.status === 404) throw new Error('arquivo ou frame do Figma nao encontrado: confira o link');
    if (!res.ok) throw new Error(`a API do Figma respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as T;
  }

  /** File metadata, whose version keys the cache; a cheaper tier than the file itself. */
  meta(fileKey: string) {
    return this.get<{ file?: { version?: string } }>(`/v1/files/${fileKey}/meta`);
  }

  nodes(fileKey: string, ids: string[]) {
    return this.get<NodesResponse>(`/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(ids.join(','))}`);
  }

  images(fileKey: string, ids: string[], format: 'png' | 'svg', scale = 1) {
    return this.get<{ err: string | null; images: Record<string, string | null> }>(
      `/v1/images/${fileKey}?ids=${encodeURIComponent(ids.join(','))}&format=${format}&scale=${scale}`,
    );
  }

  imageFills(fileKey: string) {
    return this.get<{ meta?: { images?: Record<string, string> } }>(`/v1/files/${fileKey}/images`);
  }

  /** Rendered files come from signed URLs: no token goes with them. */
  async download(url: string): Promise<Buffer> {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new Error(`download do Figma falhou (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
}

const hex = (c: Color, opacity = 1) => {
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  const a = c.a * opacity;
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${a < 0.999 ? h(a) : ''}`.toUpperCase();
};

const round = (n: number) => Math.round(n * 100) / 100;

function paint(p: Paint): string {
  const opacity = p.opacity ?? 1;
  if (p.type === 'SOLID' && p.color) return hex(p.color, opacity);
  if (p.type.startsWith('GRADIENT') && p.gradientStops) {
    return `${p.type.slice(9).toLowerCase()}-gradient(${p.gradientStops.map((s) => `${hex(s.color, opacity)} ${Math.round(s.position * 100)}%`).join(', ')})`;
  }
  if (p.type === 'IMAGE') return `imagem ${p.imageRef?.slice(0, 8) ?? ''}`;
  return p.type.toLowerCase();
}

const visible = <T extends { visible?: boolean }>(list: T[] | undefined) => (list ?? []).filter((x) => x.visible !== false);

function textStyle(s: TypeStyle, fills: Paint[] | undefined): string {
  const parts = [`${s.fontFamily} ${s.fontWeight}${s.italic ? ' italic' : ''} ${round(s.fontSize)}/${s.lineHeightPx ? round(s.lineHeightPx) : 'auto'}`];
  if (s.letterSpacing) parts.push(`ls ${round(s.letterSpacing)}`);
  if (s.textAlignHorizontal && s.textAlignHorizontal !== 'LEFT') parts.push(s.textAlignHorizontal.toLowerCase());
  if (s.textCase && s.textCase !== 'ORIGINAL') parts.push(s.textCase.toLowerCase());
  if (s.textDecoration && s.textDecoration !== 'NONE') parts.push(s.textDecoration.toLowerCase());
  const color = visible(fills).map(paint).join(' + ');
  return `${parts.join(' ')}${color ? ` ${color}` : ''}`;
}

/** The facts of one layer, in one line; positions are from the frame's top-left corner. */
function describe(node: FigmaNode, origin: { x: number; y: number }, names: { components: Record<string, string>; styles: Record<string, string>; asset?: string }): string {
  const box = node.absoluteBoundingBox;
  const where = box ? ` ${round(box.x - origin.x)},${round(box.y - origin.y)} ${round(box.width)}×${round(box.height)}` : '';
  const component = node.componentId ? names.components[node.componentId] : undefined;
  const parts = [`${node.type} "${node.name}"${component && component !== node.name ? ` (${component})` : ''}${where}`];

  if (node.type === 'TEXT' && node.style) parts.push(`${textStyle(node.style, node.fills)} "${(node.characters ?? '').replace(/\s+/g, ' ').slice(0, 80)}"`);
  if (node.layoutMode && node.layoutMode !== 'NONE') {
    const pad = [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft].map((p) => round(p ?? 0)).join(' ');
    const wrap = node.layoutWrap === 'WRAP' ? ' wrap' : '';
    parts.push(`${node.layoutMode === 'HORIZONTAL' ? 'row' : 'column'}${wrap} pad ${pad} gap ${round(node.itemSpacing ?? 0)} main ${(node.primaryAxisAlignItems ?? 'MIN').toLowerCase()} cross ${(node.counterAxisAlignItems ?? 'MIN').toLowerCase()}`);
  }
  if (node.layoutSizingHorizontal || node.layoutSizingVertical) parts.push(`size ${(node.layoutSizingHorizontal ?? '-').toLowerCase()}/${(node.layoutSizingVertical ?? '-').toLowerCase()}`);
  if (node.type !== 'TEXT' && visible(node.fills).length) parts.push(`fill ${visible(node.fills).map(paint).join(' + ')}`);
  if (visible(node.strokes).length) {
    const w = node.individualStrokeWeights
      ? `${node.individualStrokeWeights.top} ${node.individualStrokeWeights.right} ${node.individualStrokeWeights.bottom} ${node.individualStrokeWeights.left}`
      : `${round(node.strokeWeight ?? 1)}`;
    parts.push(`stroke ${w} ${visible(node.strokes).map(paint).join(' + ')} ${(node.strokeAlign ?? 'inside').toLowerCase()}`);
  }
  if (node.rectangleCornerRadii?.some((r) => r > 0)) parts.push(`radius ${node.rectangleCornerRadii.map(round).join(' ')}`);
  else if (node.cornerRadius) parts.push(`radius ${round(node.cornerRadius)}`);
  for (const e of visible(node.effects)) {
    if (e.type.endsWith('SHADOW')) parts.push(`${e.type === 'INNER_SHADOW' ? 'inset ' : ''}shadow ${round(e.offset?.x ?? 0)} ${round(e.offset?.y ?? 0)} ${round(e.radius)} ${round(e.spread ?? 0)} ${e.color ? hex(e.color) : ''}`);
    else parts.push(`${e.type.toLowerCase().replace('_', '-')} ${round(e.radius)}`);
  }
  if (node.opacity !== undefined && node.opacity < 1) parts.push(`opacity ${round(node.opacity)}`);
  const styleNames = Object.entries(node.styles ?? {}).map(([kind, id]) => `${kind} "${names.styles[id] ?? id}"`);
  if (styleNames.length) parts.push(`estilo ${styleNames.join(', ')}`);
  if (names.asset) parts.push(`→ ${names.asset}`);
  return parts.join(' | ');
}

const ICON_NAME = /(^|[\s/_-])(icon|icons|ic|logo|glyph)([\s/_-]|$)/i;

/**
 * Layers worth exporting as files: icons and logos (by their name or their
 * component's), and loose vector shapes up to 64 px. A picked layer is
 * exported whole; nothing inside it is picked again.
 */
export function pickAssets(root: FigmaNode, components: Record<string, string>): FigmaNode[] {
  const picked: FigmaNode[] = [];
  const visit = (node: FigmaNode, isRoot: boolean) => {
    if (node.visible === false) return;
    const box = node.absoluteBoundingBox;
    const small = (limit: number) => Boolean(box && box.width <= limit && box.height <= limit);
    const named = ICON_NAME.test(node.name) || ICON_NAME.test(node.componentId ? components[node.componentId] ?? '' : '');
    const vector = ['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON'].includes(node.type);
    if (!isRoot && ((named && small(128)) || (vector && small(64)))) {
      picked.push(node);
      return;
    }
    for (const child of node.children ?? []) visit(child, false);
  };
  visit(root, true);
  return picked;
}

function imageRefs(node: FigmaNode, out = new Map<string, string>()): Map<string, string> {
  for (const p of visible(node.fills)) if (p.type === 'IMAGE' && p.imageRef && !out.has(p.imageRef)) out.set(p.imageRef, node.name);
  for (const child of node.children ?? []) imageRefs(child, out);
  return out;
}

/** The frame as the model needs it: the layer tree with every value that decides how it looks, then the values in use. */
export function distill(frame: FigmaNode, names: { components: Record<string, string>; styles: Record<string, string>; assets: Map<string, string> }, maxLines = 500): string {
  const origin = frame.absoluteBoundingBox ?? { x: 0, y: 0 };
  const lines: string[] = [];
  const colors: string[] = [];
  const texts: string[] = [];
  const radii: string[] = [];
  const spacing: string[] = [];
  const shadows: string[] = [];
  const walk = (node: FigmaNode, depth: number) => {
    if (node.visible === false) return;
    const asset = names.assets.get(node.id);
    if (lines.length < maxLines) lines.push(`${'  '.repeat(depth)}- ${describe(node, origin, { ...names, asset })}`);
    for (const p of [...visible(node.fills), ...visible(node.strokes)]) if (p.type === 'SOLID' && p.color) colors.push(hex(p.color, p.opacity ?? 1));
    if (node.type === 'TEXT' && node.style) texts.push(textStyle(node.style, undefined));
    if (node.cornerRadius) radii.push(String(round(node.cornerRadius)));
    if (node.layoutMode && node.layoutMode !== 'NONE') {
      spacing.push(...[node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft, node.itemSpacing].map((v) => String(round(v ?? 0))));
    }
    for (const e of visible(node.effects)) if (e.type.endsWith('SHADOW')) shadows.push(`${round(e.offset?.x ?? 0)} ${round(e.offset?.y ?? 0)} ${round(e.radius)} ${round(e.spread ?? 0)} ${e.color ? hex(e.color) : ''}`);
    // An exported asset is drawn from its file; its inner layers are noise.
    if (!asset) for (const child of node.children ?? []) walk(child, depth + 1);
  };
  walk(frame, 0);
  const tally = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([v, n]) => `${v} (${n}×)`).join('; ') || '—';
  };
  const cut = lines.length >= maxLines ? `\n_(arvore cortada em ${maxLines} camadas: o resto esta na imagem de referencia)_` : '';
  return `${lines.join('\n')}${cut}

### Valores usados
- cores: ${tally(colors)}
- texto: ${tally(texts)}
- raios: ${tally(radii)}
- espacamentos (padding e gap): ${tally(spacing.filter((v) => v !== '0'))}
- sombras: ${tally(shadows)}`;
}

/**
 * Frames from Figma links. The version of each file keys a local cache: a
 * retry, or a second task on the same design, costs no API calls — which is
 * what makes a View or Collab seat (20 calls a month) usable at all.
 */
export async function intakeFigma(input: { refs: string[]; worktree: string; api: FigmaApi; cacheDir: string }): Promise<DesignBundle> {
  prepareDesignDir(input.worktree);
  const refs = input.refs.map(parseFigmaUrl);
  const frames: DesignFrame[] = [];
  const sections: string[] = [];
  const assets: string[] = [];

  for (const fileKey of [...new Set(refs.map((r) => r.fileKey))]) {
    const ids = [...new Set(refs.filter((r) => r.fileKey === fileKey).map((r) => r.nodeId))];
    const version = (await input.api.meta(fileKey).catch(() => null))?.file?.version ?? null;
    const cache = join(input.cacheDir, fileKey, version ?? 'sem-versao');
    mkdirSync(cache, { recursive: true });
    const cachedNodes = join(cache, `nodes-${slugify(ids.join('_'), 80)}.json`);
    const nodes: NodesResponse =
      version && existsSync(cachedNodes) ? (JSON.parse(readFileSync(cachedNodes, 'utf8')) as NodesResponse) : await input.api.nodes(fileKey, ids);
    if (version) writeFileSync(cachedNodes, JSON.stringify(nodes));

    // Files come from the cache when this version was already fetched; one API call per kind otherwise.
    const fetchAll = async (want: string[], format: 'png' | 'svg', file: (id: string) => string) => {
      const missing = want.filter((id) => !version || !existsSync(join(cache, file(id))));
      if (missing.length) {
        const { err, images } = await input.api.images(fileKey, missing, format);
        if (err) throw new Error(`o Figma nao renderizou: ${err}`);
        for (const id of missing) {
          const url = images[id];
          if (!url) throw new Error(`o Figma nao renderizou a camada ${id}`);
          writeFileSync(join(cache, file(id)), await input.api.download(url));
        }
      }
    };
    const safe = (id: string) => id.replace(/[^\w-]/g, '_');

    const docs = ids.map((id) => {
      const entry = nodes.nodes[id];
      if (!entry) throw new Error(`frame ${id} nao encontrado no arquivo ${fileKey}`);
      return { id, ...entry };
    });
    await fetchAll(ids, 'png', (id) => `frame-${safe(id)}.png`);
    const names = frameNames(docs.map((d) => d.document.name));

    for (const [i, doc] of docs.entries()) {
      const components = Object.fromEntries(Object.entries(doc.components ?? {}).map(([k, v]) => [k, v.name]));
      const styles = Object.fromEntries(Object.entries(doc.styles ?? {}).map(([k, v]) => [k, v.name]));

      const reference = `${DESIGN_DIR}/reference/${names[i]}.png`;
      copyFileSync(join(cache, `frame-${safe(doc.id)}.png`), join(input.worktree, reference));
      const png = PNG.sync.read(readFileSync(join(input.worktree, reference)));
      frames.push({ name: names[i], width: png.width, height: png.height, scale: 1, reference });

      const icons = pickAssets(doc.document, components);
      const iconNames = frameNames(icons.map((n) => n.name));
      await fetchAll(icons.map((n) => n.id), 'svg', (id) => `asset-${safe(id)}.svg`);
      const assetOf = new Map<string, string>();
      icons.forEach((node, k) => {
        const file = `${DESIGN_DIR}/assets/${iconNames[k]}.svg`;
        copyFileSync(join(cache, `asset-${safe(node.id)}.svg`), join(input.worktree, file));
        assetOf.set(node.id, file);
        assets.push(file);
      });

      const pictures = imageRefs(doc.document);
      const uncached = [...pictures.keys()].filter((ref) => !existsSync(join(cache, `fill-${ref}.png`)));
      if (pictures.size) {
        const fills = uncached.length ? ((await input.api.imageFills(fileKey)).meta?.images ?? {}) : {};
        for (const [ref, layer] of pictures) {
          const cached = join(cache, `fill-${ref}.png`);
          if (!existsSync(cached)) {
            if (!fills[ref]) continue;
            writeFileSync(cached, await input.api.download(fills[ref]));
          }
          const file = `${DESIGN_DIR}/assets/${slugify(layer, 30) || 'imagem'}-${ref.slice(0, 8)}.png`;
          copyFileSync(cached, join(input.worktree, file));
          assets.push(file);
        }
      }

      sections.push(`## ${names[i]} — ${png.width}×${png.height} (referencia: ${reference})\n\n${distill(doc.document, { components, styles, assets: assetOf })}`);
    }
  }

  const spec = `${DESIGN_DIR}/spec.md`;
  writeFileSync(
    join(input.worktree, spec),
    `# Design (Figma)\n\nValores exatos do arquivo. Posicoes em px a partir do canto superior esquerdo de cada frame; "pad" e topo, direita, baixo, esquerda.\n\n${sections.join('\n\n')}\n`,
  );
  return { source: 'figma', frames, spec, assets: [...new Set(assets)], sourceDir: null };
}
