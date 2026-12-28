import { request } from '../core/http.js';
import { robotsBlocks } from './inventory.js';
import { CMP_SCRIPTS } from './rules.js';

const PUB_ID = 'o identificador da sua conta AdSense (pub-id)';

export function plural(count, singular, pluralForm) {
  return count === 1 ? singular : pluralForm;
}

export async function fetchAdsTxt(origin) {
  const response = await request(new URL('/ads.txt', origin).href, { timeoutMs: 10000 });
  const text = response.status === 200 && !/<html/i.test(response.body || '') ? response.body : null;
  return { status: response.status, text };
}

export function buildAlerts(ctx, { adsTxt, publisher }) {
  const alerts = [];
  const pubId = publisher ? publisher.replace(/^ca-/i, '') : null;
  if (!adsTxt.text) {
    alerts.push({ id: 'ads-txt', level: 'warning', title: 'ads.txt não publicado', details: `/ads.txt respondeu ${adsTxt.status || 'sem resposta'}. Isso não impede a aprovação, mas o Google recomenda publicar o arquivo.`, recommendation: pubId ? `Publique /ads.txt com a linha abaixo, que leva ${PUB_ID}: google.com, ${pubId}, DIRECT, f08c47fec0942fa0` : `Publique /ads.txt com a linha do Google e ${PUB_ID}.` });
  } else {
    const lines = adsTxt.text.split(/\r?\n/).map((line) => line.replace(/#.*/, '').trim()).filter(Boolean);
    const google = lines.filter((line) => /^google\.com\s*,/i.test(line));
    const own = pubId ? google.find((line) => line.toLowerCase().includes(pubId.toLowerCase())) : google[0];
    if (!own) alerts.push({ id: 'ads-txt', level: 'warning', title: 'ads.txt sem o seu pub-id', details: pubId ? `O ads.txt existe, mas nenhuma linha google.com contém ${PUB_ID}, ${pubId}.` : 'O ads.txt existe, mas não tem linha google.com.', recommendation: pubId ? `Adicione a linha: google.com, ${pubId}, DIRECT, f08c47fec0942fa0` : `Adicione a linha google.com com ${PUB_ID}.` });
    else if (!/,\s*direct\s*(?:,|$)/i.test(own)) alerts.push({ id: 'ads-txt', level: 'info', title: 'ads.txt com relação diferente de DIRECT', details: `Linha encontrada: ${own}. A linha com ${PUB_ID} não declara DIRECT.`, recommendation: 'Se os anúncios são da sua própria conta, corrija a relação para DIRECT no ads.txt. Se a linha for de um parceiro que vende o seu inventário, RESELLER pode estar correto: nesse caso, mantenha a linha como está.' });
    else alerts.push({ id: 'ads-txt', level: 'ok', title: 'ads.txt com o seu pub-id', details: own });
  }
  const robots = ctx.inventory.robots.text;
  for (const agent of ['Mediapartners-Google', 'Googlebot', 'AdsBot-Google']) {
    if (robotsBlocks(robots, agent)) alerts.push({ id: `robots-${agent.toLowerCase()}`, level: 'danger', title: `robots.txt bloqueia ${agent}`, details: `O robots.txt tem Disallow: / para ${agent}. O AdSense precisa ler as páginas para revisar o site e escolher anúncios.`, recommendation: `Remova o Disallow: / para ${agent} no robots.txt.` });
  }
  const cmp = ctx.html.some((page) => page.data.scripts.some((src) => CMP_SCRIPTS.test(src)));
  if (!cmp) alerts.push({ id: 'cmp', level: 'info', title: 'Sem plataforma de consentimento (CMP) certificada', details: 'Não afeta a aprovação. Nenhum script de CMP foi encontrado, e para exibir anúncios a visitantes do Espaço Econômico Europeu, do Reino Unido e da Suíça o Google exige uma CMP certificada pelo IAB TCF.', recommendation: 'Ative a mensagem de consentimento do próprio AdSense (Privacidade e mensagens) antes de veicular anúncios para esses países.' });
  const noindexInSitemap = ctx.html.filter((page) => page.inSitemap && /noindex/i.test(`${page.data.robots || ''} ${page.xRobots || ''}`));
  const noindexCount = noindexInSitemap.length;
  if (noindexCount) alerts.push({ id: 'noindex-in-sitemap', level: 'warning', title: 'Páginas com noindex no sitemap', details: `${noindexCount} ${plural(noindexCount, 'página está no sitemap e pede para não ser indexada', 'páginas estão no sitemap e pedem para não ser indexadas')}.`, pages: noindexInSitemap.map((page) => page.finalUrl || page.url).slice(0, 30), recommendation: `Tire ${plural(noindexCount, 'essa página', 'essas páginas')} do sitemap ou remova o noindex.` });
  const maxPages = ctx.settings.maxPages;
  if (ctx.inventory.truncated) alerts.push({ id: 'inventory-truncated', level: 'warning', title: 'Inventário cortado', details: `O inventário parou no limite configurado (maxPages: ${maxPages} ${plural(maxPages, 'URL', 'URLs')}), e as demais páginas não foram avaliadas. O resultado é parcial.`, recommendation: 'Aumente adsense.maxPages na configuração ou aceite o resultado parcial.' });
  const adsLoaded = ctx.html.filter((page) => page.data.adsense.scriptLoaded).length;
  const total = ctx.html.length;
  if (adsLoaded && adsLoaded < total) alerts.push({ id: 'ads-script-partial', level: 'info', title: 'Código do AdSense em parte das páginas', details: `${adsLoaded} de ${total} páginas ${plural(adsLoaded, 'carrega', 'carregam')} o adsbygoogle.js. Para a verificação basta a meta em todas; o código completo só é necessário onde os anúncios vão aparecer.`, recommendation: 'Nenhuma ação é necessária para a verificação. Só confirme que o código completo está nas páginas onde você pretende exibir anúncios.' });
  return alerts;
}
