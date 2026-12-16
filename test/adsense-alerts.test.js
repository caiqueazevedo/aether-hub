import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAlerts, plural } from '../src/adsense/alerts.js';

const PUBLISHER = 'ca-pub-1234567890123456';
const OWN_LINE = 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0';

const htmlPage = ({ inSitemap = true, robots = '', scriptLoaded = false, scripts = ['https://fundingchoicesmessages.google.com/i/x.js'] } = {}) => ({
  url: `http://site.test/${Math.random()}`,
  inSitemap,
  data: { robots, scripts, adsense: { scriptLoaded } }
});

const context = ({ html = [htmlPage()], robots = 'User-agent: *\nAllow: /\n', truncated = false, maxPages = 200 } = {}) => ({
  html,
  inventory: { robots: { text: robots }, truncated },
  settings: { maxPages }
});

const alertsFor = (ctx, adsTxt = { status: 200, text: OWN_LINE }) => buildAlerts(ctx, { adsTxt, publisher: PUBLISHER });
const find = (alerts, id) => alerts.find((alert) => alert.id === id);

test('plural picks the singular only for exactly one', () => {
  assert.equal(plural(1, 'página', 'páginas'), 'página');
  assert.equal(plural(0, 'página', 'páginas'), 'páginas');
  assert.equal(plural(2, 'página', 'páginas'), 'páginas');
});

test('noindex in sitemap uses singular for one page', () => {
  const alert = find(alertsFor(context({ html: [htmlPage({ robots: 'noindex' }), htmlPage()] })), 'noindex-in-sitemap');
  assert.equal(alert.details, '1 página está no sitemap e pede para não ser indexada.');
  assert.match(alert.recommendation, /^Tire essa página do sitemap/);
});

test('noindex in sitemap uses plural for several pages', () => {
  const alert = find(alertsFor(context({ html: [htmlPage({ robots: 'noindex' }), htmlPage({ robots: 'noindex, follow' })] })), 'noindex-in-sitemap');
  assert.equal(alert.details, '2 páginas estão no sitemap e pedem para não ser indexadas.');
  assert.match(alert.recommendation, /^Tire essas páginas do sitemap/);
});

test('truncated inventory pluralizes the URL limit and flags a partial result', () => {
  const one = find(alertsFor(context({ truncated: true, maxPages: 1 })), 'inventory-truncated');
  const many = find(alertsFor(context({ truncated: true, maxPages: 50 })), 'inventory-truncated');
  assert.match(one.details, /\(maxPages: 1 URL\)/);
  assert.match(many.details, /\(maxPages: 50 URLs\)/);
  assert.match(many.details, /O resultado é parcial\./);
  assert.match(many.recommendation, /aceite o resultado parcial/);
});

test('partial AdSense script pluralizes the verb and always carries an action', () => {
  const one = find(alertsFor(context({ html: [htmlPage({ scriptLoaded: true }), htmlPage(), htmlPage()] })), 'ads-script-partial');
  const two = find(alertsFor(context({ html: [htmlPage({ scriptLoaded: true }), htmlPage({ scriptLoaded: true }), htmlPage()] })), 'ads-script-partial');
  assert.match(one.details, /^1 de 3 páginas carrega o adsbygoogle\.js\./);
  assert.match(two.details, /^2 de 3 páginas carregam o adsbygoogle\.js\./);
  assert.match(two.recommendation, /^Nenhuma ação é necessária para a verificação\./);
});

test('missing ads.txt explains the pub-id and does not read as a rejection', () => {
  const alert = find(alertsFor(context(), { status: 404, text: null }), 'ads-txt');
  assert.match(alert.details, /Isso não impede a aprovação, mas o Google recomenda publicar o arquivo\./);
  assert.match(alert.recommendation, /identificador da sua conta AdSense \(pub-id\)/);
  assert.match(alert.recommendation, /google\.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0$/);
});

test('ads.txt without the pub-id says no line contains it', () => {
  const alert = find(alertsFor(context(), { status: 200, text: 'google.com, pub-999, DIRECT\n' }), 'ads-txt');
  assert.match(alert.details, /nenhuma linha google\.com contém o identificador da sua conta AdSense \(pub-id\), pub-1234567890123456\./);
});

test('non-DIRECT ads.txt line keeps the RESELLER caveat explicit', () => {
  const alert = find(alertsFor(context(), { status: 200, text: 'google.com, pub-1234567890123456, RESELLER, f08c47fec0942fa0\n' }), 'ads-txt');
  assert.equal(alert.level, 'info');
  assert.match(alert.recommendation, /Se os anúncios são da sua própria conta, corrija a relação para DIRECT/);
  assert.match(alert.recommendation, /RESELLER pode estar correto/);
});

test('robots alert names only the blocked robot and asks to remove the Disallow', () => {
  const alerts = alertsFor(context({ robots: 'User-agent: AdsBot-Google\nDisallow: /\n' }));
  const robots = alerts.filter((alert) => alert.id.startsWith('robots-'));
  assert.deepEqual(robots.map((alert) => alert.id), ['robots-adsbot-google']);
  assert.equal(robots[0].recommendation, 'Remova o Disallow: / para AdsBot-Google no robots.txt.');
});

test('CMP alert opens with the approval disclaimer', () => {
  const alert = find(alertsFor(context({ html: [htmlPage({ scripts: [] })] })), 'cmp');
  assert.match(alert.details, /^Não afeta a aprovação\./);
});

test('every actionable alert has an imperative recommendation', () => {
  const ctx = context({ html: [htmlPage({ robots: 'noindex', scriptLoaded: true, scripts: [] }), htmlPage({ scripts: [] })], robots: 'User-agent: Googlebot\nDisallow: /\n', truncated: true });
  const alerts = alertsFor(ctx, { status: 404, text: null }).filter((alert) => alert.level !== 'ok');
  assert.equal(alerts.length, 6);
  for (const alert of alerts) assert.match(alert.recommendation, /^(Publique|Adicione|Corrija|Se os anúncios|Remova|Ative|Tire|Aumente|Nenhuma ação)/, alert.id);
});
