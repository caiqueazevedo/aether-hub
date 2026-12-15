import { request } from '../core/http.js';
import { robotsBlocks } from './inventory.js';
import { CMP_SCRIPTS } from './rules.js';

export async function fetchAdsTxt(origin) {
  const response = await request(new URL('/ads.txt', origin).href, { timeoutMs: 10000 });
  const text = response.status === 200 && !/<html/i.test(response.body || '') ? response.body : null;
  return { status: response.status, text };
}

export function buildAlerts(ctx, { adsTxt, publisher }) {
  const alerts = [];
  const pubId = publisher ? publisher.replace(/^ca-/i, '') : null;
  if (!adsTxt.text) {
    alerts.push({ id: 'ads-txt', level: 'warning', title: 'ads.txt não publicado', details: `/ads.txt respondeu ${adsTxt.status || 'sem resposta'}. Não reprova antes da aprovação, mas é recomendado publicar já.`, recommendation: pubId ? `Publique /ads.txt com a linha: google.com, ${pubId}, DIRECT, f08c47fec0942fa0` : 'Publique /ads.txt com a linha do Google e o seu pub-id.' });
  } else {
    const lines = adsTxt.text.split(/\r?\n/).map((line) => line.replace(/#.*/, '').trim()).filter(Boolean);
    const google = lines.filter((line) => /^google\.com\s*,/i.test(line));
    const own = pubId ? google.find((line) => line.toLowerCase().includes(pubId.toLowerCase())) : google[0];
    if (!own) alerts.push({ id: 'ads-txt', level: 'warning', title: 'ads.txt sem o seu pub-id', details: pubId ? `O ads.txt existe, mas nenhuma linha google.com tem ${pubId}.` : 'O ads.txt existe, mas não tem linha google.com.', recommendation: pubId ? `Adicione: google.com, ${pubId}, DIRECT, f08c47fec0942fa0` : 'Adicione a linha google.com com o seu pub-id.' });
    else if (!/,\s*direct\s*(?:,|$)/i.test(own)) alerts.push({ id: 'ads-txt', level: 'info', title: 'ads.txt com relação diferente de DIRECT', details: `Linha encontrada: ${own}`, recommendation: 'Para a sua própria conta, a relação é DIRECT.' });
    else alerts.push({ id: 'ads-txt', level: 'ok', title: 'ads.txt com o seu pub-id', details: own });
  }
  const robots = ctx.inventory.robots.text;
  for (const agent of ['Mediapartners-Google', 'Googlebot', 'AdsBot-Google']) {
    if (robotsBlocks(robots, agent)) alerts.push({ id: `robots-${agent.toLowerCase()}`, level: 'danger', title: `robots.txt bloqueia ${agent}`, details: `O robots.txt tem Disallow: / para ${agent}. O AdSense precisa ler as páginas para revisar e escolher anúncios.`, recommendation: `Libere ${agent} no robots.txt.` });
  }
  const cmp = ctx.html.some((page) => page.data.scripts.some((src) => CMP_SCRIPTS.test(src)));
  if (!cmp) alerts.push({ id: 'cmp', level: 'info', title: 'Sem plataforma de consentimento (CMP) certificada', details: 'Nenhum script de CMP encontrado. Não afeta a aprovação, mas para exibir anúncios a visitantes do Espaço Econômico Europeu, do Reino Unido e da Suíça o Google exige uma CMP certificada pelo IAB TCF.', recommendation: 'Ative a mensagem de consentimento do próprio AdSense (Privacidade e mensagens) antes de veicular anúncios para esses países.' });
  const noindexInSitemap = ctx.html.filter((page) => page.inSitemap && /noindex/i.test(`${page.data.robots || ''} ${page.xRobots || ''}`));
  if (noindexInSitemap.length) alerts.push({ id: 'noindex-in-sitemap', level: 'warning', title: 'Páginas com noindex no sitemap', details: `${noindexInSitemap.length} página(s) estão no sitemap e pedem para não ser indexadas.`, pages: noindexInSitemap.map((page) => page.finalUrl || page.url).slice(0, 30), recommendation: 'Tire do sitemap as páginas com noindex ou remova o noindex.' });
  if (ctx.inventory.truncated) alerts.push({ id: 'inventory-truncated', level: 'warning', title: 'Inventário cortado', details: `O inventário parou em ${ctx.settings.maxPages} URLs. Páginas além disso não foram avaliadas.`, recommendation: 'Aumente adsense.maxPages na configuração.' });
  const adsLoaded = ctx.html.filter((page) => page.data.adsense.scriptLoaded);
  if (adsLoaded.length && adsLoaded.length < ctx.html.length) alerts.push({ id: 'ads-script-partial', level: 'info', title: 'Código do AdSense em parte das páginas', details: `${adsLoaded.length} de ${ctx.html.length} páginas carregam adsbygoogle.js. Para a verificação basta a meta em todas; o código completo é necessário onde os anúncios vão aparecer.` });
  return alerts;
}
