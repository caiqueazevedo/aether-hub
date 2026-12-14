import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScenarios, allScenarios } from '../src/responsive/scenarios.js';
import { analyzeResponsive, evaluateMeasurement } from '../src/responsive/analyze.js';

const cleanMetrics = (overrides = {}) => ({
  viewport: { width: 390, height: 844, dpr: 3 },
  overflowPx: 0,
  bodyClips: false,
  wideElements: [],
  wideElementCount: 0,
  longWords: [],
  longWordCount: 0,
  textElements: 40,
  smallText: 0,
  smallTextExamples: [],
  bodyFontPx: 16,
  clippedText: [],
  clippedTextCount: 0,
  images: { total: 2, overflowing: [], distorted: [], blurry: [] },
  fixedCoverage: 0.1,
  fixedElements: [],
  ...overrides
});

test('full preset covers every device class in both orientations and every zoom kind', () => {
  const scenarios = buildScenarios({ preset: 'full' });
  const ids = new Set(scenarios.map((item) => item.id));
  assert.equal(ids.size, scenarios.length, 'scenario ids must be unique');
  for (const deviceClass of ['mobile', 'tablet', 'desktop', 'tv']) {
    for (const orientation of ['portrait', 'landscape']) {
      assert.ok(scenarios.some((item) => item.deviceClass === deviceClass && item.orientation === orientation), `${deviceClass} ${orientation}`);
    }
  }
  const kinds = new Set(scenarios.filter((item) => item.zoom).map((item) => item.zoom.kind));
  assert.deepEqual([...kinds].sort(), ['browser', 'device', 'os', 'text']);
});

test('zoom shrinks the CSS viewport and raises the pixel ratio', () => {
  const { zooms } = allScenarios();
  const reflow = zooms.find((item) => item.id === 'zoom-browser-400-desktop-1280x1024-landscape');
  assert.deepEqual(reflow.viewport, { width: 320, height: 256 });
  assert.equal(reflow.dpr, 4);
  const combined = zooms.find((item) => item.id.startsWith('zoom-os-150+browser-150'));
  assert.equal(combined.viewport.width, 853);
  assert.equal(combined.zoom.factor, 2.25);
});

test('quick preset adds the base screens that zoom scenarios compare against', () => {
  const scenarios = buildScenarios({ preset: 'quick' });
  const ids = new Set(scenarios.map((item) => item.id));
  for (const scenario of scenarios.filter((item) => item.baseId)) assert.ok(ids.has(scenario.baseId), scenario.id);
  assert.ok(scenarios.some((item) => item.supportOnly));
  assert.ok(scenarios.length < buildScenarios({ preset: 'full' }).length);
});

test('detects overflow, cut content, long words, clipped text and covering headers', () => {
  const scenario = buildScenarios({ only: ['mobile-390x844-portrait'] })[0];
  const result = evaluateMeasurement(scenario, cleanMetrics({
    overflowPx: 140,
    wideElements: [{ element: 'div.hero', beyondPx: 140, content: true }],
    longWords: [{ text: 'https://exemplo.com.br/um/caminho/muito/longo', length: 46, isLink: true }],
    longWordCount: 1,
    clippedTextCount: 1,
    clippedText: ['p.card (40px de altura escondidos)'],
    fixedCoverage: 0.5,
    fixedElements: ['header']
  }));
  assert.equal(result['resp-overflow'].pass, false);
  assert.equal(result['resp-long-words'].pass, false);
  assert.match(result['resp-long-words'].note, /link/);
  assert.equal(result['resp-text-clipped'].pass, false);
  assert.equal(result['resp-fixed-cover'].pass, false);
  assert.equal(result['resp-clipped'].pass, true);

  const hidden = evaluateMeasurement(scenario, cleanMetrics({ bodyClips: true, overflowPx: 0, wideElements: [{ element: 'section', beyondPx: 60, content: true }] }));
  assert.equal(hidden['resp-overflow'].pass, true);
  assert.equal(hidden['resp-clipped'].pass, false);

  const decorative = evaluateMeasurement(scenario, cleanMetrics({ bodyClips: true, wideElements: [{ element: 'div.blob', beyondPx: 60, content: false }] }));
  assert.equal(decorative['resp-clipped'].pass, true);
});

test('fonts sized only in vw fail the browser zoom comparison', () => {
  const zoom = allScenarios().zooms.find((item) => item.id === 'zoom-browser-200-desktop-1366x768-landscape');
  const base = cleanMetrics({ bodyFontPx: 20 });
  assert.equal(evaluateMeasurement(zoom, cleanMetrics({ bodyFontPx: 10 }), base)['resp-font-zoom'].pass, false);
  assert.equal(evaluateMeasurement(zoom, cleanMetrics({ bodyFontPx: 18 }), base)['resp-font-zoom'].pass, true);
  const textOnly = allScenarios().zooms.find((item) => item.zoom.kind === 'text');
  assert.equal(evaluateMeasurement(textOnly, cleanMetrics(), base)['resp-font-zoom'], undefined);
});

test('scores each check by the share of screen and page combinations that pass', () => {
  const scenarios = buildScenarios({ only: ['mobile-390x844-portrait', 'desktop-1366x768-landscape', 'zoom-browser-200-desktop-1366x768-landscape'] });
  const url = 'http://localhost:3000/';
  const results = [
    { scenarioId: 'mobile-390x844-portrait', url, metrics: cleanMetrics({ overflowPx: 80, wideElements: [{ element: 'table', beyondPx: 80, content: true }] }), screenshot: '/tmp/a.jpg' },
    { scenarioId: 'desktop-1366x768-landscape', url, metrics: cleanMetrics({ bodyFontPx: 18 }) },
    { scenarioId: 'zoom-browser-200-desktop-1366x768-landscape', url, metrics: cleanMetrics({ bodyFontPx: 18 }) }
  ];
  const { checks, data } = analyzeResponsive({ scenarios, results, origin: 'http://localhost:3000' });
  const overflow = checks.find((item) => item.id === 'resp-overflow');
  assert.equal(Math.round(overflow.score * 100), 67);
  assert.match(overflow.items[0], /^iPhone 13\/14/);
  assert.equal(checks.find((item) => item.id === 'resp-font-zoom').score, 1);
  assert.equal(data.classes.mobile.passed, 0);
  assert.equal(data.classes.desktop.passed, 1);
  assert.equal(data.scenarios.find((row) => row.id === 'mobile-390x844-portrait').screenshot, '/tmp/a.jpg');
});
