import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { buildAuditorArgs, compactReport, failureMessage, lineSplitter } from '../../scripts/audit-runner-lib.mjs';

const job = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  site: 'loja',
  url: 'http://localhost:3000',
  startCommand: null as string | null,
  cwd: null as string | null,
  options: {} as Record<string, unknown>,
  ...over,
});

describe('audit runner', () => {
  it('turns the run options into auditor flags', () => {
    const { args, notes } = buildAuditorArgs(
      job({ options: { maxPages: 5, categories: ['seo', 'responsive'], responsive: 'quick', lighthouse: false, ai: false, externalLinks: false } }),
      { outDir: '/r/.hub-r1', chromePath: 'C:\\chrome.exe', config: null, allowStart: false },
    );
    expect(args).toEqual([
      'http://localhost:3000', '--out', '/r/.hub-r1', '--max-pages', '5', '--only', 'seo,responsive', '--responsive', 'quick',
      '--no-lighthouse', '--no-ai', '--no-external-links', '--chrome-path', 'C:\\chrome.exe',
    ]);
    expect(notes).toEqual([]);
  });

  it('runs the start command only with --allow-start', () => {
    const site = job({ startCommand: 'npm run dev', cwd: 'G:\\site' });
    const off = buildAuditorArgs(site, { outDir: 'o', allowStart: false });
    expect(off.args).not.toContain('--start');
    expect(off.notes[0]).toMatch(/--allow-start/);
    const on = buildAuditorArgs(site, { outDir: 'o', allowStart: true });
    expect(on.args).toEqual(['http://localhost:3000', '--out', 'o', '--start', 'npm run dev', '--cwd', 'G:\\site']);
    expect(on.notes).toEqual([]);
  });

  it('asks for the AdSense evaluation with its optional files', () => {
    const { args } = buildAuditorArgs(
      job({ options: { adsense: { phase: 3, publisherId: 'ca-pub-1234567890123456', searchConsole: 'G:\\sc', review: 'revisao.json' } } }),
      { outDir: 'o', allowStart: false },
    );
    expect(args).toEqual([
      'http://localhost:3000', '--out', 'o', '--adsense', '--adsense-phase', '3', '--publisher-id', 'ca-pub-1234567890123456',
      '--search-console', 'G:\\sc', '--adsense-review', 'revisao.json',
    ]);
    expect(buildAuditorArgs(job({ options: { adsense: {} } }), { outDir: 'o' }).args).toEqual(['http://localhost:3000', '--out', 'o', '--adsense']);
    expect(buildAuditorArgs(job(), { outDir: 'o' }).args).not.toContain('--adsense');
  });

  it('trims the AdSense section of a big report but keeps its verdict and criteria', () => {
    const pages = Array.from({ length: 2000 }, (_, i) => `https://site.com/p${i}-${'x'.repeat(80)}`);
    const big = {
      url: 'u',
      overall: { score: 50, grade: 'D' },
      categories: [],
      adsense: {
        phase: 1,
        verdict: { score: 70, provisional: true, cap: 84, label: 'Corrigir primeiro' },
        vetoes: [{ id: 'privacy', title: 'Privacidade', status: 'pass', evidence: pages }],
        criteria: [{ id: 'value', name: 'Valor', weight: 25, score: 60, checks: [{ id: 'v1', title: 'V1', weight: 1, score: 0.5, pages, items: pages }] }],
        review: { pending: [{ id: 'copied-content', title: 'Copiado', hints: pages }], confirmed: [], cleared: [] },
        alerts: [{ id: 'noindex', level: 'warning', title: 'Noindex', pages }],
        inventory: { htmlPages: 2000, errors: pages.map((url) => ({ url, status: 404 })), sitemaps: [] },
      },
    };
    const { report, trimmed, bytes } = compactReport(big, 60_000);
    expect(trimmed).toBe(true);
    expect(bytes).toBeLessThanOrEqual(60_000);
    expect(report.adsense.verdict).toEqual(big.adsense.verdict);
    expect(report.adsense.criteria[0]).toMatchObject({ id: 'value', score: 60 });
    expect(report.adsense.criteria[0].checks[0].pages.length).toBeLessThanOrEqual(10);
    expect(report.adsense.review.pending[0].id).toBe('copied-content');
    expect(report.adsense.alerts[0].pages.length).toBeLessThanOrEqual(10);
  });

  it('splits streamed output into whole lines', () => {
    const split = lineSplitter();
    expect(split.push('Navegando /\nAudit')).toEqual(['Navegando /']);
    expect(split.push('ando SEO\r\n\nfim')).toEqual(['Auditando SEO']);
    expect(split.flush()).toEqual(['fim']);
    expect(split.flush()).toEqual([]);
  });

  it('keeps small reports whole and trims big ones without losing scores', () => {
    const small = { url: 'u', overall: { score: 80, grade: 'B' }, categories: [], outputDir: 'C:\\x' };
    const kept = compactReport(small);
    expect(kept.trimmed).toBe(false);
    expect(kept.report).toEqual({ url: 'u', overall: { score: 80, grade: 'B' }, categories: [] });

    const items = Array.from({ length: 3000 }, (_, i) => ({ selector: `#el-${i}`, html: 'x'.repeat(200) }));
    const big = {
      url: 'u',
      overall: { score: 50, grade: 'D' },
      categories: [{ id: 'seo', name: 'SEO', score: 50, checks: [{ id: 'a', title: 'A', weight: 1, score: 0.5, items, pages: items.map((_, i) => `/p${i}`) }] }],
      improvements: [{ id: 'a', title: 'A', overallGain: 5, pages: items.map((_, i) => `/p${i}`) }],
    };
    const { report, trimmed, bytes } = compactReport(big, 100_000);
    expect(trimmed).toBe(true);
    expect(bytes).toBeLessThanOrEqual(100_000);
    expect(report.overall).toEqual({ score: 50, grade: 'D' });
    expect(report.categories[0].checks[0]).toMatchObject({ id: 'a', score: 0.5 });
    expect(report.categories[0].checks[0].pages.length).toBeLessThanOrEqual(10);
    expect(report.notes.at(-1)).toMatch(/reduzido/);
    expect(big.categories[0].checks[0].items).toHaveLength(3000);
  });

  it('explains a run that ended without a report', () => {
    expect(failureMessage(2, ['a', '', 'Erro: site fora do ar'])).toBe('O auditor terminou com código 2 e sem relatório: a | Erro: site fora do ar');
    expect(failureMessage(null, [])).toBe('O auditor foi interrompido');
  });
});
