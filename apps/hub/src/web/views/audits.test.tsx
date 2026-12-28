import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditReport, AuditRun, AuditSite, FleetMessage } from '../../shared/types';
import { FleetSocketProvider } from '../hooks/fleet-socket';
import {
  adsenseOptions, adsenseTone, applyRunToSites, checkStatus, explainChecks, formatDelta, overallLosses, parseReportFile, scoreDelta, scoreTone, siteAddress, sortSites, upsertRun,
} from '../lib/audits';
import { AuditReportView } from './AuditReportView';
import { AuditsView } from './AuditsView';

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send() {}
  close() {}
  push(message: FleetMessage) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }
}

const run = (over: Partial<AuditRun> = {}): AuditRun => ({
  id: 'r1',
  siteSlug: 'loja',
  status: 'done',
  origin: 'hub',
  requestedBy: 'caique@example.com',
  options: {},
  cancelRequested: false,
  runner: 'pc',
  logTail: [],
  error: null,
  score: 72,
  grade: 'C',
  mode: 'browser',
  pages: 3,
  categories: [],
  createdAt: 1,
  startedAt: 1,
  finishedAt: 2,
  ...over,
});

const site = (over: Partial<AuditSite> = {}): AuditSite => ({
  slug: 'loja',
  name: 'Loja',
  url: 'http://localhost:3000',
  startCommand: null,
  cwd: null,
  options: {},
  createdAt: 1,
  updatedAt: 1,
  lastRun: run(),
  lastScored: run(),
  ...over,
});

/** An old report (no v2 fields): two categories, weights 2 and 1. */
const report = (): AuditReport => ({
  url: 'http://localhost:3000',
  overall: { score: 70, grade: 'C' },
  weights: { seo: 2, security: 1 },
  pagesAudited: [{ url: 'http://localhost:3000/', status: 200, title: 'Início' }],
  categories: [
    {
      id: 'seo',
      name: 'SEO',
      score: 55,
      checks: [
        { id: 'title', title: 'Título da página', weight: 1, score: 0.1, impact: 'high', effort: 'low', details: 'Sem <title> em 2 páginas', recommendation: 'Escreva um título único', pages: ['http://localhost:3000/a'] },
        { id: 'meta', title: 'Meta description', weight: 1, score: 1 },
        { id: 'lh', title: 'Lighthouse SEO', weight: 1, score: null, source: 'skipped' },
      ],
    },
    { id: 'security', name: 'Segurança', score: 100, checks: [{ id: 'https', title: 'HTTPS', weight: 1, score: 1 }] },
  ],
  improvements: [
    { category: 'seo', categoryName: 'SEO', id: 'title', title: 'Título da página', impact: 'high', effort: 'low', recommendation: 'Escreva um título único', overallGain: 30 },
  ],
});

const adsense = (): NonNullable<AuditReport['adsense']> => ({
  phase: 1,
  publisherId: 'ca-pub-1234567890123456',
  verdict: {
    score: 84, rawScore: 88, provisional: true, cap: 84, capped: true, notMeasured: ['Sinais de procura e indexação'], blocked: false,
    failedVetoes: [], band: 'reenvio-condicional', status: 'reenvio-condicional', label: 'Reenvio condicional, sem bloqueios duros, depois da revisão humana de 1 item(ns)', clean: false,
  },
  vetoes: [
    { id: 'privacy', title: 'Política de privacidade com cookies de anúncios do Google', status: 'pass', source: 'heurística', details: 'Encontrada em /privacidade.' },
    { id: 'copied-content', title: 'Sem conteúdo copiado ou raspado de outros sites', status: 'review', source: 'revisão humana', details: 'Não medido, revisão humana.' },
  ],
  criteria: [
    { id: 'value', name: 'Valor único e utilidade real das ferramentas', weight: 25, score: 80, status: 'partial', lost: 5, checks: [{ id: 'value-task', title: 'Tarefa e público claros', weight: 3, score: 0.8 }] },
    { id: 'demand', name: 'Sinais de procura e indexação', weight: 5, score: null, status: 'not_measured', lost: null, checks: [] },
  ],
  review: { pending: [{ id: 'copied-content', title: 'Conteúdo copiado', details: 'Confira se o texto é próprio.' }], confirmed: [], cleared: [] },
  alerts: [{ id: 'ads-txt', level: 'warning', title: 'ads.txt não publicado', details: '/ads.txt respondeu 404.' }],
  inventory: { htmlPages: 40 },
  provisionalCap: 84,
});

describe('audit helpers', () => {
  it('completes the site address with https:// when asked, keeping explicit schemes and localhost', () => {
    expect(siteAddress(' tools.codes ', true)).toEqual({ url: 'https://tools.codes' });
    expect(siteAddress('tools.codes/blog?x=1', true)).toEqual({ url: 'https://tools.codes/blog?x=1' });
    expect(siteAddress('http://tools.codes', true)).toEqual({ url: 'http://tools.codes' });
    expect(siteAddress('HTTPS://tools.codes', true)).toEqual({ url: 'HTTPS://tools.codes' });
    expect(siteAddress('localhost:3000', true)).toEqual({ url: 'http://localhost:3000' });
    expect(siteAddress('127.0.0.1:8080/app', true)).toEqual({ url: 'http://127.0.0.1:8080/app' });
    expect(siteAddress('localhostel.com', true)).toEqual({ url: 'https://localhostel.com' });
    expect(siteAddress('//tools.codes', true)).toEqual({ url: 'https://tools.codes' });
    expect(siteAddress('tools .codes', true)).toEqual({ error: expect.stringMatching(/Endereço inválido/) });
    expect(siteAddress('ftp://tools.codes', true)).toEqual({ error: expect.stringMatching(/Endereço/) });
    expect(siteAddress('tools.codes', false)).toEqual({ error: expect.stringMatching(/http:\/\/ ou https:\/\//) });
    expect(siteAddress('localhost:3000', false)).toEqual({ error: expect.stringMatching(/Endereço/) });
    expect(siteAddress('http://localhost:4321', false)).toEqual({ url: 'http://localhost:4321' });
  });

  it('cleans the AdSense form fields and reads the verdict tone', () => {
    expect(adsenseOptions({ phase: 1, publisherId: ' ', searchConsole: '', review: '' })).toEqual({ options: { phase: 1 } });
    expect(adsenseOptions({ phase: 3, publisherId: 'ca-pub-1234567890123456', searchConsole: ' G:\\sc ', review: 'r.json' }))
      .toEqual({ options: { phase: 3, publisherId: 'ca-pub-1234567890123456', searchConsole: 'G:\\sc', review: 'r.json' } });
    expect(adsenseOptions({ phase: 1, publisherId: 'pub-12', searchConsole: '', review: '' })).toEqual({ error: expect.stringMatching(/Publisher ID/) });
    expect(adsenseTone({ blocked: true, band: 'pronto', clean: true })).toBe('fail');
    expect(adsenseTone({ blocked: false, band: 'pronto', clean: true })).toBe('pass');
    expect(adsenseTone({ blocked: false, band: 'pronto', clean: false })).toBe('warn');
    expect(adsenseTone({ blocked: false, band: 'nao-reenviar', clean: false })).toBe('fail');
  });

  it('tones and labels scores and checks', () => {
    expect([scoreTone(95), scoreTone(60), scoreTone(10), scoreTone(null)]).toEqual(['good', 'fair', 'poor', 'none']);
    expect([checkStatus({ score: null }).label, checkStatus({ score: 1 }).label, checkStatus({ score: 0.6 }).label, checkStatus({ score: 0 }).label])
      .toEqual(['Não avaliado', 'OK', 'Atenção', 'Falhou']);
    expect([formatDelta(scoreDelta(80, 70)), formatDelta(scoreDelta(70, 80)), formatDelta(scoreDelta(70, 70)), formatDelta(scoreDelta(70, null))])
      .toEqual(['+10', '−10', '=', '']);
  });

  it('computes what each check and category cost for reports without the v2 numbers', () => {
    const r = report();
    expect(overallLosses(r)).toEqual([{ category: r.categories[0], lost: 30 }]);
    const [title, meta, skipped] = explainChecks(r, r.categories[0]);
    expect(title).toMatchObject({ id: 'title', lost: 45, lostOverall: 30, weightShare: 50 });
    expect(title.toReach100).toBe('Sem <title> em 2 páginas. Escreva um título único.');
    expect(meta).toMatchObject({ lost: 0, toReach100: 'Nada a fazer: passou.' });
    expect(skipped).toMatchObject({ lost: 0, weightShare: 0 });
    expect(skipped.toReach100).toMatch(/Não entrou na nota/);
  });

  it('keeps the numbers a v2 report already carries', () => {
    const r = report();
    r.categories[0].share = 50;
    r.categories[0].checks[0] = { ...r.categories[0].checks[0], lost: 40, lostOverall: 20, weightShare: 33, toReach100: 'Faça X.' };
    expect(explainChecks(r, r.categories[0])[0]).toMatchObject({ lost: 40, lostOverall: 20, weightShare: 33, toReach100: 'Faça X.' });
    expect(overallLosses(r)[0].lost).toBe(22.5);
  });

  it('applies pushed runs to the list and the cards', () => {
    const queued = run({ id: 'r2', status: 'queued', score: null, grade: null, createdAt: 5, finishedAt: null });
    expect(upsertRun([run()], queued).map((r) => r.id)).toEqual(['r2', 'r1']);
    const [card] = applyRunToSites([site()], queued);
    expect(card.lastRun?.id).toBe('r2');
    expect(card.lastScored?.id).toBe('r1');
    const [done] = applyRunToSites([card], { ...queued, status: 'done', score: 90, finishedAt: 9 });
    expect(done.lastScored?.score).toBe(90);
  });

  it('puts open audits first, then the worst score', () => {
    const sites = sortSites([
      site({ slug: 'a', name: 'A', lastScored: run({ score: 90 }) }),
      site({ slug: 'b', name: 'B', lastScored: run({ score: 40 }) }),
      site({ slug: 'c', name: 'C', lastRun: run({ status: 'running' }), lastScored: run({ score: 99 }) }),
    ]);
    expect(sites.map((s) => s.slug)).toEqual(['c', 'b', 'a']);
  });

  it('reads a report file, bare or wrapped, and rejects anything else', () => {
    const r = report();
    expect(parseReportFile(JSON.stringify(r)).url).toBe(r.url);
    expect(parseReportFile(JSON.stringify({ report: r })).url).toBe(r.url);
    expect(() => parseReportFile('{')).toThrow(/JSON válido/);
    expect(() => parseReportFile('{"a":1}')).toThrow(/report.json/);
  });
});

interface Call { method: string; url: string; body: unknown }

function serve(opts: { sites?: AuditSite[]; runs?: AuditRun[]; runners?: { slug: string; name: string; seenAt: number }[] } = {}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url === '/api/audits') return json({ sites: opts.sites ?? [], runs: opts.runs ?? [], runners: opts.runners ?? [] });
    if (url === '/api/audits/sites' && method === 'POST') {
      return json({ site: site({ slug: 'novo', name: (body as { name: string }).name, url: (body as { url: string }).url, lastRun: null, lastScored: null }) }, 201);
    }
    if (url === '/api/audits/sites/loja/runs' && method === 'POST') {
      return json({ run: run({ id: 'r9', status: 'queued', score: null, grade: null, createdAt: 10, finishedAt: null }) }, 201);
    }
    if (url === '/api/audits/runs/r1') return json({ run: run({ categories: [] }), site: site(), report: report(), previous: run({ id: 'r0', score: 60, finishedAt: 1, categories: [{ id: 'seo', name: 'SEO', score: 50, grade: 'D', weight: 2 }] }) });
    if (url === '/api/audits/runs/r2') return json({ run: run({ id: 'r2' }), site: site(), report: { ...report(), adsense: adsense() }, previous: null });
    if (url === '/api/audits/runs/r5') return json({ run: run({ id: 'r5', status: 'running', score: null, logTail: ['Auditando /'] }), site: site(), report: null, previous: null });
    if (url === '/api/audits/runs/r5/cancel') return json({ run: run({ id: 'r5', status: 'running', cancelRequested: true }) });
    return json({ error: 'não encontrado' }, 404);
  });
  return calls;
}

function renderAt(path: string) {
  return render(
    <FleetSocketProvider url="ws://t">
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/auditoria" element={<AuditsView />} />
          <Route path="/auditoria/r/:runId" element={<AuditReportView />} />
        </Routes>
      </MemoryRouter>
    </FleetSocketProvider>,
  );
}

beforeEach(() => vi.stubGlobal('WebSocket', FakeSocket));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AuditsView', () => {
  it('lists sites, queues an audit and follows its log by push', async () => {
    const calls = serve({ sites: [site()], runs: [run()] });
    renderAt('/auditoria');
    const card = (await screen.findByText('Loja', { selector: '.au-site-name' })).closest('li')!;
    expect(within(card).getByLabelText('Nota 72, conceito C')).toBeTruthy();
    expect(screen.getByText(/Nenhum executor ligado/)).toBeTruthy();

    await userEvent.click(within(card).getByRole('button', { name: /Auditar agora/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/audits/sites/loja/runs')).toBe(true));
    expect(await within(card).findByText(/Esperando o executor/)).toBeTruthy();

    FakeSocket.last!.push({ kind: 'audit', run: run({ id: 'r9', status: 'running', score: null, logTail: ['Auditando /contato'], createdAt: 10, finishedAt: null }) });
    expect(await within(card).findByText('Auditando /contato')).toBeTruthy();
    expect(within(card).getByRole('button', { name: /Cancelar/ })).toBeTruthy();
  });

  it('shows the runner as on when it claimed something a moment ago', async () => {
    serve({ sites: [site()], runners: [{ slug: 'pc', name: 'PC', seenAt: Date.now() }] });
    renderAt('/auditoria');
    expect(await screen.findByText('Executor ligado: @pc')).toBeTruthy();
  });

  it('adds a site with its options', async () => {
    const calls = serve();
    renderAt('/auditoria');
    await screen.findByText('Nenhum site ainda.');
    await userEvent.click(screen.getByRole('button', { name: /Novo site/ }));
    const form = screen.getByRole('form', { name: 'Novo site' });
    await userEvent.type(within(form).getByPlaceholderText('http://localhost:3000'), 'http://localhost:4321');
    await userEvent.type(within(form).getByPlaceholderText('Meu site'), 'Blog');
    await userEvent.click(within(form).getByLabelText('SEO'));
    await userEvent.click(within(form).getByRole('button', { name: 'Adicionar site' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')).toBeTruthy());
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')!;
    expect(post.body).toMatchObject({ name: 'Blog', url: 'http://localhost:4321', startCommand: null, options: { maxPages: 10, responsive: 'full', categories: ['seo'] } });
    expect(await screen.findByText('Blog', { selector: '.au-site-name' })).toBeTruthy();
  });

  it('adds https:// to an address typed without it, unless the box is unticked', async () => {
    const calls = serve();
    renderAt('/auditoria');
    await screen.findByText('Nenhum site ainda.');
    await userEvent.click(screen.getByRole('button', { name: /Novo site/ }));
    const form = screen.getByRole('form', { name: 'Novo site' });
    const box = within(form).getByLabelText(/Colocar https:\/\/ sozinho/);
    expect(box).toHaveProperty('checked', true);

    await userEvent.click(box);
    await userEvent.type(within(form).getByPlaceholderText('http://localhost:3000'), 'tools.codes');
    await userEvent.click(within(form).getByRole('button', { name: 'Adicionar site' }));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')).toBeUndefined();

    await userEvent.click(box);
    await userEvent.click(within(form).getByRole('button', { name: 'Adicionar site' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')).toBeTruthy());
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')!;
    expect(post.body).toMatchObject({ name: 'tools.codes', url: 'https://tools.codes' });
  });

  it('turns on the AdSense evaluation for a site', async () => {
    const calls = serve();
    renderAt('/auditoria');
    await screen.findByText('Nenhum site ainda.');
    await userEvent.click(screen.getByRole('button', { name: /Novo site/ }));
    const form = screen.getByRole('form', { name: 'Novo site' });
    await userEvent.type(within(form).getByPlaceholderText('http://localhost:3000'), 'https://tools.codes');
    expect(within(form).queryByPlaceholderText('ca-pub-0000000000000000')).toBeNull();
    await userEvent.click(within(form).getByLabelText(/prontidão para o Google AdSense/));
    await userEvent.selectOptions(within(form).getByLabelText('Fase'), '3');
    await userEvent.type(within(form).getByPlaceholderText('ca-pub-0000000000000000'), 'pub-1');
    await userEvent.click(within(form).getByRole('button', { name: 'Adicionar site' }));
    expect(await within(form).findByRole('alert')).toHaveProperty('textContent', expect.stringMatching(/Publisher ID/));

    await userEvent.clear(within(form).getByPlaceholderText('ca-pub-0000000000000000'));
    await userEvent.type(within(form).getByPlaceholderText('ca-pub-0000000000000000'), 'ca-pub-1234567890123456');
    await userEvent.click(within(form).getByRole('button', { name: 'Adicionar site' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')).toBeTruthy());
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/audits/sites')!;
    expect((post.body as { options: unknown }).options).toMatchObject({ adsense: { phase: 3, publisherId: 'ca-pub-1234567890123456' } });
  });
});

describe('AuditReportView', () => {
  it('shows the score, what was missing for 100 and the checks of the worst category', async () => {
    serve();
    renderAt('/auditoria/r/r1');
    expect(await screen.findByLabelText('Nota 70, conceito C')).toBeTruthy();
    expect(screen.getByText('+10')).toBeTruthy();
    const missing = screen.getByRole('region', { name: 'O que faltou para 100' });
    expect(within(missing).getByText('−30 na nota geral')).toBeTruthy();
    const detail = screen.getByRole('region', { name: 'Detalhes de SEO' });
    expect(within(detail).getByText('Sem <title> em 2 páginas. Escreva um título único.')).toBeTruthy();
    expect(within(detail).getByText('Falhou')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'O que fazer primeiro' })).getByText('+30 na nota geral')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /Segurança/ }));
    expect(screen.getByRole('region', { name: 'Detalhes de Segurança' })).toBeTruthy();
  });

  it('shows the AdSense evaluation apart from the categories', async () => {
    serve();
    renderAt('/auditoria/r/r2');
    const summary = await screen.findByRole('region', { name: 'Prontidão para o AdSense' });
    expect(within(summary).getByLabelText('AdSense nota 84')).toBeTruthy();
    expect(within(summary).getByText(/provisória, teto 84 \(sem o teto seria 88\)/)).toBeTruthy();
    expect(within(summary).getByText(/1 pendente\(s\) de revisão humana/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Vetos AdSense' })).toBeNull();

    await userEvent.click(within(summary).getByRole('button', { name: 'Ver avaliação AdSense' }));
    const vetoes = screen.getByRole('region', { name: 'Vetos AdSense' });
    expect(within(vetoes).getByText('Revisão humana')).toBeTruthy();
    const criteria = screen.getByRole('region', { name: 'Critérios AdSense' });
    expect(within(criteria).getByText('Valor único e utilidade real das ferramentas')).toBeTruthy();
    expect(within(criteria).getByText('redistribuído')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Revisão humana AdSense' })).getByText('copied-content')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Alertas AdSense' })).getByText('ads.txt não publicado')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /Detalhes de/ })).toBeNull();

    await userEvent.click(within(screen.getByRole('region', { name: 'Categorias' })).getByRole('button', { name: /^SEO/ }));
    expect(screen.getByRole('region', { name: 'Detalhes de SEO' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Vetos AdSense' })).toBeNull();
  });

  it('follows a running audit and asks to cancel it', async () => {
    const calls = serve();
    renderAt('/auditoria/r/r5');
    expect(await screen.findByText('Auditando /')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Cancelar/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/audits/runs/r5/cancel')).toBe(true));
  });
});
