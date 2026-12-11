import { check, ratioScore } from '../core/check.js';
import { hostOf } from '../crawl/urls.js';

const TRACKERS = [
  { pattern: /google-analytics\.com|googletagmanager\.com|analytics\.google\.com/, name: 'Google Analytics / Tag Manager' },
  { pattern: /doubleclick\.net|googleadservices\.com|googlesyndication\.com/, name: 'Google Ads' },
  { pattern: /connect\.facebook\.net|facebook\.com\/tr/, name: 'Meta Pixel' },
  { pattern: /hotjar\.com/, name: 'Hotjar' },
  { pattern: /clarity\.ms/, name: 'Microsoft Clarity' },
  { pattern: /analytics\.tiktok\.com/, name: 'TikTok Pixel' },
  { pattern: /snap\.licdn\.com|ads\.linkedin\.com/, name: 'LinkedIn Insight' },
  { pattern: /static\.ads-twitter\.com|analytics\.twitter\.com/, name: 'X/Twitter Ads' },
  { pattern: /bat\.bing\.com/, name: 'Microsoft Ads' },
  { pattern: /cdn\.segment\.com|api\.segment\.io/, name: 'Segment' },
  { pattern: /mixpanel\.com/, name: 'Mixpanel' },
  { pattern: /amplitude\.com/, name: 'Amplitude' },
  { pattern: /rdstation|d335luupugsy2\.cloudfront\.net/, name: 'RD Station' },
  { pattern: /hs-scripts\.com|hs-analytics\.net|hubspot\.com/, name: 'HubSpot' },
  { pattern: /yandex\.ru\/metrika|mc\.yandex/, name: 'Yandex Metrica' }
];
const TRACKING_COOKIES = /^(_ga|_gid|_gat|_gcl|_fbp|_fbc|_hj|_clck|_clsk|_uet|_ttp|li_|IDE|NID|__hstc|hubspotutk|_rdtrk|ajs_)/;
const CONSENT_TEXT = /(cookies?|consentimento|lgpd|privacidade).{0,200}(aceit|concord|permit|gerenci|prefer|rejeit|recus)|(aceit|concord|permit|gerenci|prefer|rejeit|recus).{0,200}cookies?|accept all|reject all|cookie (settings|preferences)/is;
const CONSENT_SCRIPTS = /cookiebot|onetrust|cookieyes|usercentrics|didomi|iubenda|termly|cookie-?consent|osano|quantcast|adopt|privacytools|lgpd/i;
const POLICY_LINK = /pol[ií]tica de privacidade|privacidade|privacy|lgpd|prote[cç][aã]o de dados/i;

export default {
  id: 'privacy',
  name: 'Privacidade/LGPD',
  async run({ pages, mode }) {
    const checks = [];
    const total = pages.length;
    const home = pages[0];

    const trackersFound = new Map();
    for (const page of pages) {
      const urls = [...(page.requests ?? []).map((req) => req.url), ...page.dom.scripts.map((script) => script.src).filter(Boolean), ...page.dom.iframes];
      for (const url of urls) for (const tracker of TRACKERS) if (tracker.pattern.test(url)) trackersFound.set(tracker.name, (trackersFound.get(tracker.name) ?? new Set()).add(page.url));
    }
    const consentScript = pages.some((page) => page.dom.scripts.some((script) => CONSENT_SCRIPTS.test(script.src || '')) || (page.requests ?? []).some((req) => CONSENT_SCRIPTS.test(req.url)));
    const consentBanner = consentScript || CONSENT_TEXT.test(home.dom.text);
    const trackingCookies = [...new Set(pages.flatMap((page) => (page.cookies ?? []).filter((cookie) => TRACKING_COOKIES.test(cookie.name)).map((cookie) => cookie.name)))];

    if (trackersFound.size || trackingCookies.length) {
      checks.push(check({ id: 'privacy-consent-banner', title: 'Aviso de consentimento de cookies', weight: 5, score: consentBanner ? 1 : 0, impact: 'critical', effort: 'medium', details: consentBanner ? 'Aviso ou ferramenta de consentimento detectado.' : 'O site usa rastreadores e não mostra pedido de consentimento.', recommendation: 'Use um banner de consentimento que bloqueie rastreadores até o usuário aceitar (LGPD art. 7º e 8º).' }));
      const beforeConsent = mode === 'browser' ? trackingCookies : [];
      checks.push(check({ id: 'privacy-tracking-before-consent', title: 'Rastreadores só depois do consentimento', weight: 5, score: trackersFound.size === 0 && !beforeConsent.length ? 1 : consentScript && !beforeConsent.length ? 0.7 : 0, impact: 'critical', effort: 'medium', items: [...[...trackersFound.keys()].map((name) => `Rastreador carregado sem interação: ${name}`), ...beforeConsent.map((name) => `Cookie de rastreamento gravado sem interação: ${name}`)], details: 'O auditor não clica em nenhum botão; tudo que aparece aqui carregou antes de qualquer aceite.', recommendation: 'Carregue Analytics, Pixel e afins só após o aceite (ex.: Google Consent Mode, carregamento condicional).' }));
    } else {
      checks.push(check({ id: 'privacy-tracking-before-consent', title: 'Rastreadores só depois do consentimento', weight: 5, score: 1, impact: 'critical', effort: 'medium', details: 'Nenhum rastreador conhecido carregou sem interação.' }));
    }

    const policyPages = pages.filter((page) => page.dom.links.some((link) => POLICY_LINK.test(link.text) || POLICY_LINK.test(link.href || '')));
    checks.push(check({ id: 'privacy-policy-link', title: 'Link para a política de privacidade', weight: 4, score: ratioScore(total - policyPages.length, total), impact: 'high', effort: 'low', pages: pages.filter((page) => !policyPages.includes(page)).map((page) => page.url), recommendation: 'Coloque o link da política de privacidade no rodapé de todas as páginas.' }));

    const dataForms = pages.filter((page) => page.dom.forms.some((form) => form.collectsPersonalData));
    if (dataForms.length) {
      const withoutNotice = dataForms.filter((page) => !POLICY_LINK.test(page.dom.text) && !policyPages.includes(page));
      checks.push(check({ id: 'privacy-form-notice', title: 'Formulários que coletam dados informam a finalidade', weight: 3, score: ratioScore(withoutNotice.length, dataForms.length), impact: 'high', effort: 'low', pages: withoutNotice.map((page) => page.url), recommendation: 'Perto do botão de envio, diga para que os dados serão usados e linke a política de privacidade.' }));
    }

    const thirdPartyHosts = new Set();
    for (const page of pages) for (const req of page.requests ?? []) if (req.thirdParty) thirdPartyHosts.add(hostOf(req.url));
    checks.push(check({ id: 'privacy-third-parties', title: 'Poucos domínios de terceiros', weight: 2, score: thirdPartyHosts.size <= 5 ? 1 : thirdPartyHosts.size >= 20 ? 0 : 1 - (thirdPartyHosts.size - 5) / 15, impact: 'medium', effort: 'medium', items: [...thirdPartyHosts].sort(), details: `${thirdPartyHosts.size} domínios de terceiros recebem visitas dos usuários.`, recommendation: 'Cada terceiro recebe o IP e dados do visitante. Remova os que não são necessários e liste os demais na política.' }));

    const googleFonts = pages.some((page) => (page.requests ?? []).some((req) => /fonts\.(googleapis|gstatic)\.com/.test(req.url)) || page.dom.stylesheets.some((href) => /fonts\.googleapis\.com/.test(href || '')));
    checks.push(check({ id: 'privacy-fonts', title: 'Fontes servidas pelo próprio site', weight: 1, score: googleFonts ? 0 : 1, impact: 'low', effort: 'low', details: googleFonts ? 'Google Fonts carregadas do CDN do Google.' : '', recommendation: 'Hospede as fontes no próprio domínio; é mais rápido e não envia o IP do visitante ao Google.' }));

    const thirdPartyCookies = [...new Set(pages.flatMap((page) => (page.cookies ?? []).filter((cookie) => cookie.thirdParty).map((cookie) => `${cookie.name} (${cookie.domain})`)))];
    if (thirdPartyCookies.length) checks.push(check({ id: 'privacy-third-party-cookies', title: 'Sem cookies de terceiros sem consentimento', weight: 3, score: consentBanner ? 0.5 : 0, impact: 'high', effort: 'medium', items: thirdPartyCookies, recommendation: 'Bloqueie cookies de terceiros até o aceite.' }));
    return checks;
  }
};
