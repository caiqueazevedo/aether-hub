import { check } from '../core/check.js';
import { DEVICE_CLASSES } from './scenarios.js';

export const RESPONSIVE_CHECKS = [
  {
    id: 'resp-overflow',
    title: 'Sem rolagem horizontal em nenhuma tela',
    weight: 5,
    impact: 'critical',
    effort: 'medium',
    recommendation: 'Encontre o elemento indicado (largura fixa, imagem, tabela ou texto sem quebra) e limite com max-width: 100%, unidades relativas ou um layout que se reorganize no breakpoint.'
  },
  {
    id: 'resp-clipped',
    title: 'Conteúdo não cortado nas laterais',
    weight: 3,
    impact: 'high',
    effort: 'medium',
    recommendation: 'O conteúdo passa da tela mas fica escondido (overflow-x: hidden no body/html ou elemento fixo largo demais). Corrija a largura do elemento em vez de esconder a sobra.'
  },
  {
    id: 'resp-long-words',
    title: 'Palavras e links longos quebram linha',
    weight: 3,
    impact: 'high',
    effort: 'low',
    recommendation: 'Aplique overflow-wrap: anywhere (ou break-word) nos blocos de texto; para URLs exibidas, encurte o texto do link ou use word-break: break-all só nelas.'
  },
  {
    id: 'resp-font-zoom',
    title: 'Fontes acompanham o zoom do navegador e do sistema',
    weight: 3,
    impact: 'high',
    effort: 'low',
    recommendation: 'Evite font-size só em vw ou com clamp() cujo teto não cresce com o zoom; combine rem com vw (ex.: calc(1rem + 0.5vw)) para o texto aumentar quando a pessoa der zoom.'
  },
  {
    id: 'resp-font-min',
    title: 'Texto legível em celular, tablet e com zoom do aparelho (12px ou mais)',
    weight: 2,
    impact: 'medium',
    effort: 'low',
    recommendation: 'Use pelo menos 16px no texto corrido e 12px em legendas; não reduza a fonte nos breakpoints menores.'
  },
  {
    id: 'resp-text-clipped',
    title: 'Texto não fica escondido em caixas de altura fixa',
    weight: 2,
    impact: 'medium',
    effort: 'low',
    recommendation: 'Troque height fixa por min-height e remova overflow: hidden de caixas com texto; se o corte for intencional, use text-overflow: ellipsis ou line-clamp.'
  },
  {
    id: 'resp-images-fit',
    title: 'Imagens cabem na área e mantêm a proporção',
    weight: 3,
    impact: 'medium',
    effort: 'low',
    recommendation: 'Use img { max-width: 100%; height: auto; } e, quando largura e altura forem fixadas juntas, object-fit: cover ou contain.'
  },
  {
    id: 'resp-images-sharp',
    title: 'Imagens nítidas em telas de alta densidade e com zoom',
    weight: 1,
    impact: 'low',
    effort: 'medium',
    recommendation: 'Ofereça versões maiores com srcset/sizes (ou SVG para ícones e logos) para telas com densidade 2x, 3x e com zoom.'
  },
  {
    id: 'resp-fixed-cover',
    title: 'Cabeçalhos e barras fixas não tomam a tela',
    weight: 2,
    impact: 'medium',
    effort: 'medium',
    recommendation: 'Elementos fixos ou sticky devem ocupar no máximo um terço da altura; em telas baixas (celular deitado, zoom alto) deixe o cabeçalho rolar com a página ou reduza a altura.'
  }
];

const FONT_ZOOM_KINDS = new Set(['browser', 'os']);

function shortUrl(url, origin) {
  try {
    const parsed = new URL(url);
    return parsed.origin === origin ? parsed.pathname + parsed.search : url;
  } catch {
    return url;
  }
}

export function evaluateMeasurement(scenario, metrics, baseMetrics) {
  const result = {};
  const cutContent = metrics.wideElements.filter((item) => item.content !== false);
  result['resp-overflow'] = metrics.overflowPx > 5 && !metrics.bodyClips
    ? { pass: false, note: `${metrics.overflowPx}px de rolagem lateral${metrics.wideElements[0] ? `; maior culpado: ${metrics.wideElements[0].element} (${metrics.wideElements[0].beyondPx}px além)` : ''}` }
    : { pass: true };
  result['resp-clipped'] = cutContent.length && (metrics.bodyClips || metrics.overflowPx <= 5)
    ? { pass: false, note: `${cutContent.length} elemento(s) cortado(s): ${cutContent.slice(0, 2).map((item) => `${item.element} (${item.beyondPx}px)`).join('; ')}` }
    : { pass: true };
  result['resp-long-words'] = metrics.longWordCount
    ? { pass: false, note: metrics.longWords.slice(0, 2).map((item) => `${item.isLink ? 'link' : 'palavra'} "${item.text}" (${item.length} caracteres)`).join('; ') }
    : { pass: true };
  if (scenario.zoom && FONT_ZOOM_KINDS.has(scenario.zoom.kind) && baseMetrics?.bodyFontPx && metrics.bodyFontPx) {
    const physicalRatio = (metrics.bodyFontPx * scenario.zoom.factor) / baseMetrics.bodyFontPx;
    const expected = 1 + (scenario.zoom.factor - 1) * 0.5;
    result['resp-font-zoom'] = physicalRatio + 0.01 >= expected
      ? { pass: true }
      : { pass: false, note: `texto ficou ${Math.round(physicalRatio * 100)}% do tamanho original com zoom de ${Math.round(scenario.zoom.factor * 100)}% (esperado pelo menos ${Math.round(expected * 100)}%)` };
  }
  const smallTextCounts = scenario.isMobile || scenario.zoom?.kind === 'device';
  if (smallTextCounts && metrics.textElements) {
    const ratio = metrics.smallText / metrics.textElements;
    result['resp-font-min'] = ratio > 0.02
      ? { pass: false, partial: Math.max(0, 1 - ratio * 4), note: `${metrics.smallText} de ${metrics.textElements} blocos abaixo de 12px${metrics.smallTextExamples[0] ? `, ex.: ${metrics.smallTextExamples[0]}` : ''}` }
      : { pass: true };
  }
  result['resp-text-clipped'] = metrics.clippedTextCount
    ? { pass: false, note: metrics.clippedText.slice(0, 2).join('; ') }
    : { pass: true };
  if (metrics.images.total) {
    const fitProblems = [...metrics.images.overflowing, ...metrics.images.distorted];
    result['resp-images-fit'] = fitProblems.length ? { pass: false, note: fitProblems.slice(0, 2).join('; ') } : { pass: true };
    result['resp-images-sharp'] = metrics.images.blurry.length ? { pass: false, note: `${metrics.images.blurry.length} imagem(ns) esticada(s): ${metrics.images.blurry.slice(0, 2).join('; ')}` } : { pass: true };
  }
  result['resp-fixed-cover'] = metrics.fixedCoverage > 0.35
    ? { pass: false, note: `elementos fixos cobrem ${Math.round(metrics.fixedCoverage * 100)}% da altura (${metrics.fixedElements.slice(0, 2).join('; ')})` }
    : { pass: true };
  return result;
}

export function analyzeResponsive({ scenarios, results, origin }) {
  const byKey = new Map(results.map((item) => [`${item.scenarioId}|${item.url}`, item]));
  const scored = scenarios.filter((scenario) => !scenario.supportOnly);
  const tallies = new Map(RESPONSIVE_CHECKS.map((definition) => [definition.id, { total: 0, points: 0, failures: [], pages: new Set(), scenarios: new Set() }]));
  const matrix = [];
  const errors = [];

  for (const scenario of scored) {
    const row = { id: scenario.id, label: scenario.label, deviceClass: scenario.deviceClass, orientation: scenario.orientation, viewport: scenario.viewport, dpr: scenario.dpr, zoom: scenario.zoom, screenshot: null, pages: [] };
    for (const item of results.filter((entry) => entry.scenarioId === scenario.id)) {
      if (item.screenshot && !row.screenshot) row.screenshot = item.screenshot;
      if (item.error || !item.metrics) {
        errors.push(`${scenario.label} — ${shortUrl(item.url, origin)}: ${item.error ?? 'sem medidas'}`);
        row.pages.push({ url: item.url, error: item.error ?? 'sem medidas', checks: {} });
        continue;
      }
      const base = scenario.baseId ? byKey.get(`${scenario.baseId}|${item.url}`)?.metrics : null;
      const evaluation = evaluateMeasurement(scenario, item.metrics, base);
      for (const [id, outcome] of Object.entries(evaluation)) {
        const tally = tallies.get(id);
        tally.total += 1;
        tally.points += outcome.pass ? 1 : outcome.partial ?? 0;
        if (!outcome.pass) {
          tally.pages.add(item.url);
          tally.scenarios.add(scenario.id);
          tally.failures.push(`${scenario.label} — ${shortUrl(item.url, origin)}: ${outcome.note}`);
        }
      }
      row.pages.push({ url: item.url, overflowPx: item.metrics.overflowPx, bodyFontPx: item.metrics.bodyFontPx, checks: Object.fromEntries(Object.entries(evaluation).map(([id, outcome]) => [id, outcome.pass ? 'pass' : 'fail'])) });
    }
    row.passed = row.pages.length > 0 && row.pages.every((page) => !page.error && Object.values(page.checks).every((status) => status === 'pass'));
    matrix.push(row);
  }

  const classes = {};
  for (const [id, name] of Object.entries(DEVICE_CLASSES)) {
    const rows = matrix.filter((row) => row.deviceClass === id);
    if (!rows.length) continue;
    const passed = rows.filter((row) => row.passed).length;
    classes[id] = { name, scenarios: rows.length, passed, portrait: rows.filter((row) => row.orientation === 'portrait').length, landscape: rows.filter((row) => row.orientation === 'landscape').length };
  }

  const checks = RESPONSIVE_CHECKS.map((definition) => {
    const tally = tallies.get(definition.id);
    if (!tally.total) {
      return check({ ...definition, score: null, details: definition.id === 'resp-font-zoom' ? 'Nenhum cenário de zoom do navegador ou do sistema com texto corrido para comparar.' : 'Nenhum cenário aplicável foi medido.', source: 'skipped' });
    }
    const failed = tally.scenarios.size;
    return check({
      ...definition,
      score: tally.points / tally.total,
      details: failed ? `Falhou em ${failed} de ${scored.length} tela(s) (${tally.total - Math.round(tally.points)} de ${tally.total} combinações de tela e página).` : `Passou nas ${tally.total} combinações de tela e página.`,
      pages: [...tally.pages],
      items: tally.failures.slice(0, 40),
      source: 'playwright'
    });
  });

  return {
    checks,
    data: {
      kind: 'responsive',
      checkIds: RESPONSIVE_CHECKS.map((definition) => ({ id: definition.id, title: definition.title })),
      classes,
      scenarios: matrix,
      errors
    }
  };
}
