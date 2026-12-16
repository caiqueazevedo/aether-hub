import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/core/config.js';
import { runAdsense } from '../src/adsense/index.js';
import { renderAdsense } from '../src/adsense/render.js';
import { computeVerdict, bandFor } from '../src/adsense/verdict.js';
import { summarizeCsv, loadSearchConsole } from '../src/adsense/search-console.js';
import { applyReview, loadReview } from '../src/adsense/review.js';
import { minhash, minhashSimilarity, shingles, simhash, hamming } from '../src/adsense/similarity.js';
import { robotsBlocks } from '../src/adsense/inventory.js';
import { words } from '../src/adsense/page.js';
import { makePdf, makePng, makeWav } from '../src/adsense/fixtures.js';
import { editorialSections } from '../src/adsense/criteria.js';

const PUB = 'ca-pub-1234567890123456';
const footer = '<footer><a href="/sobre">Sobre</a> <a href="/contato">Contato</a> <a href="/privacidade">Privacidade</a> <a href="/termos">Termos</a></footer>';
const head = (title, extra = '') => `<head><meta charset="utf-8"><title>${title}</title><meta name="google-adsense-account" content="${PUB}">${extra}</head>`;
const page = (title, main, { lang = 'pt-BR', extra = '', nav = '' } = {}) => `<!doctype html><html lang="${lang}">${head(title, extra)}<body><nav><a href="/">Início</a> <a href="/guias/comprimir-pdf">Guia</a>${nav}</nav><main>${main}</main>${footer}</body></html>`;
const filler = (topic, n) => Array.from({ length: n }, (_, index) => `${topic} parágrafo ${index} com exemplos próprios sobre ${topic} e detalhes do caso ${index * 7}.`).join(' ');

const arena = (name) => `<h1>${name} em 60 segundos</h1><p>Crie ${name} agora.</p><p>${filler('documento comercial', 8)}</p>`;

const toolBody = (name, own) => `<h1>${name}</h1><input type="file"><button>Processar</button>
<h2>Para que serve</h2><p>${own} Ideal para freelancers que enviam arquivos todo dia.</p>
<h2>Como usar</h2><ol><li>Escolha o arquivo</li><li>Clique em processar</li><li>Baixe o resultado</li></ol>
<h2>Exemplo real</h2><p>${filler(name, 6)}</p>
<h2>Limites</h2><p>Arquivos até 50 MB.</p>
<h2>Perguntas frequentes</h2><details><summary>É grátis?</summary><p>Sim.</p></details><details><summary>Guarda o arquivo?</summary><p>Não.</p></details>
<p><a href="/guias/comprimir-pdf">Leia o guia</a></p>`;

const ROUTES = {
  '/robots.txt': ['text/plain', 'User-agent: *\nAllow: /\nSitemap: http://HOST/sitemap.xml\nSitemap: http://HOST/sitemap-arena.xml\n'],
  '/ads.txt': ['text/plain', 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n'],
  '/sitemap.xml': ['application/xml', '<?xml version="1.0"?><sitemapindex><sitemap><loc>http://HOST/sitemap-pages.xml</loc></sitemap></sitemapindex>'],
  '/sitemap-pages.xml': ['application/xml', `<?xml version="1.0"?><urlset>${['/', '/comprimir-pdf', '/converter-imagem', '/guias/comprimir-pdf', '/sobre', '/contato', '/privacidade', '/termos', '/orfa', '/baixar-videos-do-youtube'].map((p) => `<url><loc>http://HOST${p}</loc><lastmod>2026-11-25</lastmod></url>`).join('')}</urlset>`],
  '/sitemap-arena.xml': ['application/xml', '<?xml version="1.0"?><urlset><url><loc>http://HOST/arena/proposta</loc></url><url><loc>http://HOST/arena/orcamento</loc></url></urlset>'],
  '/': ['text/html', page('Ferramentas grátis', `<h1>Ferramentas grátis para arquivos</h1><p>${filler('início', 3)}</p><a href="/comprimir-pdf">Comprimir PDF</a> <a href="/converter-imagem">Converter imagem</a> <a href="/arena/proposta">Proposta</a> <a href="/arena/orcamento">Orçamento</a> <a href="/en/">English</a> <a href="/baixar-videos-do-youtube">Vídeos</a>`)],
  '/comprimir-pdf': ['text/html', page('Comprimir PDF online', toolBody('Comprimir PDF', 'Reduz o tamanho de PDFs escaneados sem perder a leitura.'), { extra: '<meta name="description" content="Comprima arquivos PDF no navegador, sem enviar nada para servidores e sem perder qualidade de leitura.">' })],
  '/converter-imagem': ['text/html', page('Converter imagem', toolBody('Converter imagem', 'Converte PNG em JPG e WebP mantendo a transparência quando possível.'), { extra: '<meta name="description" content="Converta imagens PNG, JPG e WebP direto no navegador, com controle de qualidade e tamanho final.">' })],
  '/guias/comprimir-pdf': ['text/html', page('Guia: comprimir PDF', `<article><h1>Como comprimir PDF</h1><p>${filler('compressão', 10)}</p><a href="/comprimir-pdf">Abrir a ferramenta</a></article>`, { extra: '<script type="application/ld+json">{"@type":"Article","datePublished":"2026-11-25","dateModified":"2026-12-10"}</script>' })],
  '/sobre': ['text/html', page('Sobre', '<h1>Sobre</h1><p>Site criado por Maria Exemplo, desenvolvedora há dez anos.</p>')],
  '/contato': ['text/html', page('Contato', '<h1>Contato</h1><p><a href="mailto:oi@example.com">oi@example.com</a></p>')],
  '/privacidade': ['text/html', page('Privacidade', '<h1>Política de privacidade</h1><p>Fornecedores terceiros, incluindo o Google, usam cookies para veicular anúncios com base em visitas anteriores. Você pode desativar em <a href="https://adssettings.google.com">Configurações de anúncios</a>.</p>')],
  '/termos': ['text/html', page('Termos', '<h1>Termos de uso</h1><p>Use com responsabilidade.</p>')],
  '/orfa': ['text/html', page('Página órfã', `<h1>Página órfã</h1><p>${filler('órfã', 4)}</p>`)],
  '/baixar-videos-do-youtube': ['text/html', page('Baixar vídeos do YouTube', `<h1>Baixar vídeos do YouTube</h1><p>${filler('vídeo', 3)}</p>`)],
  '/arena/proposta': ['text/html', page('Proposta em 60 segundos', arena('Proposta'))],
  '/arena/orcamento': ['text/html', page('Orçamento em 60 segundos', arena('Orçamento')).replace(/<meta name="google-adsense-account"[^>]*>/, '')],
  '/en/': ['text/html', page('Free tools', `<h1>Ferramentas</h1><p>${filler('inglês falso', 3)}</p>`)]
};

function startSite() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const host = req.headers.host;
      const route = ROUTES[req.url.split('?')[0]];
      if (!route) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<html><body>404</body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': `${route[0]}; charset=utf-8` });
      res.end(route[1].replaceAll('HOST', host));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('adsense readiness end to end on a fixture site', { timeout: 60000 }, async () => {
  const server = await startSite();
  const dir = await mkdtemp(path.join(tmpdir(), 'adsense-'));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const config = await loadConfig(null, { url, adsense: { enabled: true, phase: 1 }, output: { dir } });
    const categories = [{ id: 'technical', name: 'Técnico', score: 90 }, { id: 'mobile', name: 'Mobile', score: 80 }];
    const result = await runAdsense(config, { categories, now: new Date('2026-12-15T12:00:00Z') });

    assert.equal(result.criteria.length, 9);
    assert.equal(result.criteria.reduce((sum, item) => sum + item.weight, 0), 100);
    assert.equal(result.publisherId, PUB);
    assert.equal(result.inventory.htmlPages, 13, 'inventory covers every page of the fixture site');
    assert.equal(result.inventory.sitemaps.find((item) => item.url.endsWith('/sitemap-arena.xml'))?.entries, 2, 'inventory reads robots-only sitemaps too');
    assert.ok(result.inventory.sitemaps.find((item) => item.url.endsWith('/sitemap-pages.xml'))?.inIndex, 'inventory follows sitemap indexes');

    const veto = (id) => result.vetoes.find((item) => item.id === id);
    assert.equal(veto('ownership').status, 'fail', 'arena page without meta fails ownership');
    assert.ok(veto('ownership').evidence.some((line) => line.includes('/arena/orcamento')));
    assert.equal(veto('policy').status, 'fail');
    assert.ok(veto('policy').evidence.some((line) => line.includes('baixar-videos-do-youtube')));
    assert.equal(veto('privacy-ads-cookies').status, 'pass');
    assert.equal(veto('copied-content').status, 'review');
    assert.equal(veto('deceptive-pages').status, 'review');
    assert.equal(veto('smoke').status, 'not_measured');

    assert.equal(result.verdict.blocked, true);
    assert.equal(result.verdict.status, 'bloqueado');
    assert.equal(result.verdict.provisional, true);
    assert.ok(result.verdict.score <= 84);
    assert.ok(result.verdict.notMeasured.some((item) => /Search Console/.test(item)));
    assert.ok(result.review.pending.some((item) => item.id === 'copied-content'));

    const criterion = (id) => result.criteria.find((item) => item.id === id);
    assert.equal(criterion('demand').status, 'not_measured');
    assert.equal(criterion('demand').score, null);
    assert.equal(criterion('value').status, 'partial');
    assert.ok(criterion('trust').score >= 90, `trust ${criterion('trust').score}`);
    const orphans = criterion('architecture').checks.find((item) => item.id === 'architecture-orphans');
    assert.ok(orphans.pages.some((url) => url.endsWith('/orfa')));
    const enCheck = criterion('i18n').checks.find((item) => item.id === 'i18n-en-real');
    assert.ok(enCheck.score < 1, 'fake /en page is flagged');
    const swap = criterion('originality').checks.find((item) => item.id === 'originality-name-swap');
    assert.ok(swap.pages.some((url) => url.includes('/arena/')), 'arena pages with the same text are flagged');
    assert.ok(criterion('technical').checks.filter((item) => item.score !== null).length === 2);

    assert.equal(result.alerts.find((alert) => alert.id === 'ads-txt').level, 'ok');

    const reviewFile = path.join(dir, 'review.json');
    await writeFile(reviewFile, JSON.stringify({ items: [{ id: 'copied-content', status: 'cleared' }, { id: 'deceptive-pages', status: 'confirmed', note: 'botão falso' }] }));
    const reviewed = await runAdsense({ ...config, adsense: { ...config.adsense, review: reviewFile } }, { categories, now: new Date('2026-12-15T12:00:00Z') });
    assert.equal(reviewed.vetoes.find((item) => item.id === 'copied-content').status, 'pass');
    assert.equal(reviewed.vetoes.find((item) => item.id === 'deceptive-pages').status, 'fail');
    assert.ok(!reviewed.review.pending.some((item) => item.id === 'copied-content'));

    const html = renderAdsense(result, { escape: (value) => String(value ?? '').replace(/[&<>"]/g, '') });
    assert.match(html, /Pendentes de revisão humana/);
    assert.match(html, /provisória/);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('verdict applies bands, provisional cap and vetoes', () => {
  const criteria = [
    { id: 'a', name: 'A', weight: 75, score: 95, status: 'measured', checks: [] },
    { id: 'b', name: 'B', weight: 25, score: null, status: 'not_measured', checks: [] }
  ];
  const pass = [{ id: 'x', title: 'X', status: 'pass' }];
  const provisional = computeVerdict({ criteria, vetoes: pass, pendingReview: [] });
  assert.equal(provisional.rawScore, 95);
  assert.equal(provisional.score, 84);
  assert.equal(provisional.capped, true);
  assert.equal(provisional.band, 'reenvio-condicional');
  const measured = computeVerdict({ criteria: [criteria[0]], vetoes: pass, pendingReview: [{ id: 'p' }] });
  assert.equal(measured.score, 95);
  assert.equal(measured.band, 'pronto');
  assert.equal(measured.clean, false);
  assert.match(measured.label, /revisão humana/);
  const blocked = computeVerdict({ criteria: [criteria[0]], vetoes: [{ id: 'v', title: 'V', status: 'fail' }], pendingReview: [] });
  assert.equal(blocked.status, 'bloqueado');
  assert.equal(bandFor(59).id, 'nao-reenviar');
  assert.equal(bandFor(60).id, 'corrigir-primeiro');
  assert.equal(bandFor(75).id, 'reenvio-condicional');
  assert.equal(bandFor(85).id, 'pronto');
});

test('search console exports in Portuguese and JSON', async () => {
  const rows = ['"Data","Cliques","Impressões","CTR","Posição"', ...Array.from({ length: 30 }, (_, index) => `"2026-11-${String(index + 1).padStart(2, '0')}","2","100","2%","8,5"`)];
  const summary = summarizeCsv(rows.join('\n'));
  assert.equal(summary.clicks, 56);
  assert.equal(summary.impressions, 2800);
  assert.equal(summary.days, 28);
  const indexed = summarizeCsv('Date,Not indexed,Indexed\n2026-12-01,40,120\n2026-12-02,38,125\n');
  assert.equal(indexed.indexedPages, 125);
  const dir = await mkdtemp(path.join(tmpdir(), 'gsc-'));
  try {
    await writeFile(path.join(dir, 'Gráfico.csv'), rows.join('\n'));
    await writeFile(path.join(dir, 'paginas.json'), JSON.stringify({ indexedPages: 90 }));
    const merged = await loadSearchConsole(dir);
    assert.equal(merged.clicks, 56);
    assert.equal(merged.indexedPages, 90);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('review decisions split pending, confirmed and cleared', async () => {
  const decisions = await loadReview({ a: 'confirmado', b: { status: 'cleared', note: 'ok' } });
  const split = applyReview([{ id: 'a' }, { id: 'b' }, { id: 'c' }], decisions);
  assert.deepEqual(split.pending.map((item) => item.id), ['c']);
  assert.deepEqual(split.confirmed.map((item) => item.id), ['a']);
  assert.equal(split.cleared[0].note, 'ok');
});

test('similarity helpers separate rewritten text from name swaps', () => {
  const base = words('Esta ferramenta gera propostas comerciais em segundos para freelancers que precisam responder clientes rapidamente com preço e prazo claros');
  const swapped = words('Esta ferramenta gera orçamentos comerciais em segundos para freelancers que precisam responder clientes rapidamente com preço e prazo claros');
  const different = words('Calcule o imposto do MEI com a tabela atual, veja a data do DAS e entenda o que muda quando o faturamento passa do limite anual');
  const sig = (tokens) => minhash(shingles(tokens, 3));
  assert.ok(minhashSimilarity(sig(base), sig(swapped)) > minhashSimilarity(sig(base), sig(different)));
  const layout = (tags) => simhash(shingles(tags, 4));
  const tags = 'main h1 p h2 p h2 ol li li li h2 p details summary p'.split(' ');
  assert.ok(hamming(layout(tags), layout(tags)) === 0);
});

test('robots blocks and generated fixtures', () => {
  assert.equal(robotsBlocks('User-agent: Mediapartners-Google\nDisallow: /\n', 'Mediapartners-Google'), true);
  assert.equal(robotsBlocks('User-agent: *\nDisallow: /admin\n', 'Mediapartners-Google'), false);
  assert.equal(makePng().subarray(1, 4).toString(), 'PNG');
  assert.match(makePdf().toString('latin1'), /^%PDF-1\.4[\s\S]*%%EOF\n$/);
  assert.equal(makeWav().subarray(8, 12).toString(), 'WAVE');
});

test('a tool page counts the FAQ section when its body links to the tool own FAQ page', () => {
  const tool = (links) => ({ url: 'https://x.test/comprimir-imagem/', data: { headings: [], orderedSteps: 0, detailsCount: 0, ldTypes: [], links } });
  const link = (href, text = 'Ver respostas', inChrome = false) => ({ href, text, inChrome });

  assert.ok(editorialSections(tool([link('https://x.test/comprimir-imagem/perguntas-frequentes/')])).has('faq'));
  assert.ok(editorialSections(tool([link('https://x.test/comprimir-imagem/ajuda/', 'Perguntas frequentes')])).has('faq'));
  assert.ok(!editorialSections(tool([link('https://x.test/comprimir-imagem/perguntas-frequentes/', 'FAQ', true)])).has('faq'));
  assert.ok(!editorialSections(tool([link('https://x.test/faq/', 'Perguntas frequentes')])).has('faq'));
  assert.ok(!editorialSections(tool([link('https://x.test/comprimir-imagem/exemplo/')])).has('faq'));
});
