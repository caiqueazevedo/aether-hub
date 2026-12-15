export const POLICY_LISTS = [
  { id: 'media-download', name: 'Download de mídia de terceiros', severity: 'veto', pattern: /\b(baixar|download(?:er)?|salvar)\s+(?:v[ií]deos?|fotos?|stories|reels|shorts|m[úu]sicas?|[áa]udios?)\s+(?:do|da|de|from)\s+(?:youtube|instagram|tiktok|facebook|twitter|kwai|pinterest|spotify|soundcloud|vimeo)\b|\b(?:youtube|instagram|tiktok|facebook|twitter|spotify|soundcloud)\s*(?:video\s*)?(?:downloader|to\s*mp[34]|para\s*mp[34])\b|\b(?:savefrom|y2mate|ssstik|snaptik|savetik|igram)\b/i },
  { id: 'adult', name: 'Conteúdo adulto', severity: 'veto', pattern: /\b(?:porn[oô]?|pornografia|pornographic|xxx|sexo expl[ií]cito|explicit sex|conte[úu]do adulto|adult content|nudes|onlyfans|camgirls?|hentai|nsfw)\b/i },
  { id: 'piracy', name: 'Pirataria ou violação de direitos', severity: 'veto', pattern: /\b(?:crackead[oa]s?|keygen|serial key|warez|torrent de (?:filmes|jogos|s[ée]ries)|iptv pirata|filmes? gr[áa]tis completos?|burlar paywall|paywall bypass|bypass paywall)\b/i },
  { id: 'fraud', name: 'Documentos falsos ou fraude', severity: 'veto', pattern: /\b(?:documentos? falsos?|fake (?:id|documents?)|gerador de cart[õo]es? de cr[ée]dito|cc gen|cart[õo]es? clonados?)\b/i },
  { id: 'click-incentive', name: 'Incentivo a clicar em anúncios', severity: 'veto', pattern: /\b(?:clique nos an[úu]ncios|click (?:on )?(?:the |our )?ads|apoie clicando|ajude clicando nos an[úu]ncios)\b/i },
  { id: 'gambling', name: 'Apostas (restrito, conferir)', severity: 'review', pattern: /\b(?:cassino online|online casino|apostas esportivas|sports betting|slots? online|bet online)\b/i },
  { id: 'weapons-drugs', name: 'Armas ou drogas (conferir)', severity: 'review', pattern: /\b(?:comprar armas|buy guns|comprar drogas|buy drugs)\b/i }
];

export const ADS_COOKIES = [
  /google[\s\S]{0,400}?(?:cookies?|identificadores|identifiers)[\s\S]{0,400}?(?:an[úu]ncios?|publicidade|ads|advertis|adsense|doubleclick)/i,
  /(?:an[úu]ncios?|publicidade|ads|advertis|adsense|doubleclick)[\s\S]{0,400}?google[\s\S]{0,400}?(?:cookies?|identificadores|identifiers)/i,
  /(?:cookies?|identificadores|identifiers)[\s\S]{0,400}?google[\s\S]{0,400}?(?:an[úu]ncios?|publicidade|ads|advertis|adsense|doubleclick)/i
];
export const ADS_OPT_OUT = /adssettings\.google|g\.co\/adsettings|aboutads\.info|youronlinechoices|myadcenter\.google|configura[çc][õo]es de an[úu]ncios|ads settings|ad settings/i;
export const RESPONSIBLE = /(?:criad[oa]|feit[oa]|mantid[oa]|desenvolvid[oa]|escrit[oa]|editad[oa])\s+por|respons[áa]vel|fundador|quem (?:faz|est[áa] por tr[áa]s)|created by|built by|made by|maintained by|founder|who(?:'s| is) behind|run by/i;
export const AUDIENCE = /\bpara (?:quem|voc[êe] que|profissionais|freelancers?|aut[ôo]nom[oa]s|empresas|pequen[oa]s|mei|estudantes|professores|lojistas|criadores|fot[óo]grafos|advogad[oa]s|designers?|desenvolvedores)|\bideal para\b|\bfeit[oa] para\b|\bpensad[oa] para\b|\bwho (?:is it|it's|this is) for\b|\bbuilt for\b|\bdesigned for\b|\bmade for\b|\bperfect for\b/i;

export const TRUST_KINDS = {
  about: { name: 'Sobre', path: /\/(?:sobre|about|about-us|quem-somos|sobre-nos)\/?$/i, link: /^(?:sobre|about|about us|quem somos|sobre n[óo]s)$/i },
  contact: { name: 'Contato', path: /\/(?:contato|contact|contact-us|fale-conosco)\/?$/i, link: /^(?:contato|contact|contact us|fale conosco)$/i },
  privacy: { name: 'Privacidade', path: /\/(?:privacidade|privacy|privacy-policy|politica-de-privacidade|pol[ií]tica-de-privacidade)\/?$/i, link: /^(?:privacidade|privacy|pol[ií]tica de privacidade|privacy policy|privacy notice)$/i },
  terms: { name: 'Termos', path: /\/(?:termos|terms|termos-de-uso|terms-of-use|terms-of-service|termos-e-condicoes)\/?$/i, link: /^(?:termos|terms|termos de uso|terms of use|terms of service|termos e condi[çc][õo]es)$/i }
};

export const EDITORIAL_SECTIONS = [
  { id: 'purpose', name: 'Para que serve', pattern: /para que serve|o que (?:[ée]|faz)\b|what (?:is|it does)|what does|sobre (?:a|o|esta|este) (?:ferramenta|calculadora|app|gerador)|about (?:this|the) tool/i },
  { id: 'use-cases', name: 'Casos de uso', pattern: /casos? de uso|quando usar|para quem|quem usa|use cases?|when to use|who (?:is it|it's) for|ideal para/i },
  { id: 'steps', name: 'Passo a passo', pattern: /passo a passo|como usar|como funciona|how to use|how it works|step[- ]by[- ]step|\bpassos?\b/i },
  { id: 'example', name: 'Exemplo real', pattern: /exemplos?|examples?|na pr[áa]tica|in practice|caso real|real case/i },
  { id: 'limits', name: 'Limites', pattern: /limites|limita[çc][õo]es|o que (?:ela|ele|a ferramenta|o app) n[ãa]o faz|restri[çc][õo]es|limitations|limits|what it (?:does not|doesn't) do|cuidados|aten[çc][ãa]o/i },
  { id: 'faq', name: 'FAQ', pattern: /perguntas frequentes|\bfaq\b|d[úu]vidas|frequently asked|questions/i }
];

export const CMP_SCRIPTS = /fundingchoices\.google\.com|fundingchoicesmessages\.google\.com|cookiebot|onetrust|cookielaw\.org|quantcast|didomi|usercentrics|iubenda|sourcepoint|consensu\.org|cookieyes|axeptio|termly|osano/i;

export const DEFAULT_GUIDE_PATTERNS = ['/(?:guias|guides|blog|artigos|articles|tutoriais|tutorials)/[^/]+'];
