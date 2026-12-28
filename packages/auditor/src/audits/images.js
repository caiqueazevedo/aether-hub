import { check, ratioScore, skipped } from '../core/check.js';
import { failingLighthouseAudits } from '../tools/lighthouse.js';

const HEAVY_BYTES = 200 * 1024;

export default {
  id: 'images',
  name: 'Imagens',
  async run({ pages, lighthouse }) {
    const checks = [];
    const images = [];
    for (const page of pages) {
      const rendered = new Map((page.rendered?.images ?? []).map((image) => [image.src, image]));
      const requests = new Map((page.requests ?? []).filter((req) => req.type === 'image' || /^image\//.test(req.contentType || '')).map((req) => [req.url, req]));
      for (const image of page.dom.images) {
        if (!image.src || image.src.startsWith('data:')) continue;
        images.push({ ...image, page: page.url, rendered: rendered.get(image.src) ?? null, request: requests.get(image.src) ?? null });
      }
    }
    if (!images.length) return [skipped('img-none', 'Imagens', 'Nenhuma imagem encontrada nas páginas auditadas.')];
    const total = images.length;
    const pagesOf = (list) => [...new Set(list.map((image) => image.page))];

    const noAlt = images.filter((image) => image.alt === null && image.role !== 'presentation');
    checks.push(check({ id: 'img-alt', title: 'Imagens com texto alternativo', weight: 4, score: ratioScore(noAlt.length, total), impact: 'high', effort: 'low', pages: pagesOf(noAlt), items: noAlt.slice(0, 20).map((image) => image.src), details: `${noAlt.length} de ${total} imagens sem atributo alt.`, recommendation: 'Descreva cada imagem no alt. Imagens decorativas levam alt="".' }));

    const broken = images.filter((image) => (image.request && image.request.failed) || (image.rendered && image.rendered.complete && image.rendered.naturalWidth === 0));
    checks.push(check({ id: 'img-broken', title: 'Sem imagens quebradas', weight: 4, score: ratioScore(broken.length, total), impact: 'high', effort: 'low', pages: pagesOf(broken), items: broken.map((image) => image.src), details: `${broken.length} imagens não carregam.`, recommendation: 'Corrija o caminho ou remova as imagens quebradas.' }));

    const sized = images.filter((image) => image.request?.size);
    if (sized.length) {
      const heavy = sized.filter((image) => image.request.size > HEAVY_BYTES);
      checks.push(check({ id: 'img-weight', title: 'Imagens leves (até 200 KB)', weight: 3, score: ratioScore(heavy.length, sized.length), impact: 'high', effort: 'low', pages: pagesOf(heavy), items: heavy.map((image) => `${image.src} (${Math.round(image.request.size / 1024)} KB)`), details: `${heavy.length} imagens acima de 200 KB.`, recommendation: 'Comprima as imagens (qualidade 75–85) e redimensione para o tamanho exibido.' }));
      const legacy = sized.filter((image) => /image\/(jpeg|png|gif|bmp)/.test(image.request.contentType || '') && image.request.size > 30 * 1024);
      checks.push(check({ id: 'img-format', title: 'Formatos modernos (WebP/AVIF)', weight: 2, score: ratioScore(legacy.length, sized.length), impact: 'medium', effort: 'medium', pages: pagesOf(legacy), items: legacy.map((image) => image.src), details: `${legacy.length} imagens grandes em JPEG/PNG/GIF.`, recommendation: 'Converta para WebP ou AVIF, com <picture> para fallback se precisar.' }));
    }

    const renderedImages = images.filter((image) => image.rendered && image.rendered.renderedWidth > 0);
    if (renderedImages.length) {
      const oversized = renderedImages.filter((image) => image.rendered.naturalWidth > image.rendered.renderedWidth * 2.2 && image.rendered.naturalWidth > 400 && !image.srcset);
      checks.push(check({ id: 'img-dimensions', title: 'Imagens no tamanho exibido', weight: 2, score: ratioScore(oversized.length, renderedImages.length), impact: 'medium', effort: 'medium', pages: pagesOf(oversized), items: oversized.map((image) => `${image.src} (${image.rendered.naturalWidth}px exibida em ${image.rendered.renderedWidth}px)`), details: `${oversized.length} imagens muito maiores que o espaço onde aparecem.`, recommendation: 'Gere versões menores e use srcset/sizes.' }));
      const eager = renderedImages.filter((image) => image.rendered.belowFold && image.loading !== 'lazy');
      checks.push(check({ id: 'img-lazy', title: 'Lazy loading abaixo da dobra', weight: 2, score: ratioScore(eager.length, renderedImages.filter((image) => image.rendered.belowFold).length), impact: 'medium', effort: 'low', pages: pagesOf(eager), details: `${eager.length} imagens fora da tela inicial carregam de imediato.`, recommendation: 'Adicione loading="lazy" nas imagens abaixo da dobra.' }));
    } else {
      const eager = images.filter((image) => image.loading !== 'lazy');
      checks.push(check({ id: 'img-lazy', title: 'Lazy loading nas imagens', weight: 1, score: images.length > 3 ? ratioScore(Math.max(0, eager.length - 2), images.length - 2) : 1, impact: 'low', effort: 'low', pages: pagesOf(eager), details: 'Estimativa sem navegador: considera que as 2 primeiras imagens ficam acima da dobra.', recommendation: 'Adicione loading="lazy" nas imagens abaixo da dobra.' }));
    }

    const noDimensions = images.filter((image) => !image.widthAttr || !image.heightAttr);
    checks.push(check({ id: 'img-size-attrs', title: 'width e height declarados (evita layout pulando)', weight: 2, score: ratioScore(noDimensions.length, total), impact: 'medium', effort: 'low', pages: pagesOf(noDimensions), details: `${noDimensions.length} imagens sem width/height.`, recommendation: 'Declare width e height (ou aspect-ratio no CSS) para reservar o espaço da imagem.' }));

    for (const failing of failingLighthouseAudits(lighthouse, ['uses-optimized-images', 'modern-image-formats', 'uses-responsive-images', 'offscreen-images', 'efficient-animated-content'])) {
      checks.push(check({ id: `img-lh-${failing.id}`, title: failing.title, weight: 2, score: failing.score, impact: 'medium', effort: 'medium', pages: failing.pages, details: failing.displayValue, source: 'lighthouse' }));
    }
    return checks;
  }
};
