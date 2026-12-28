import { z } from 'zod';
import { check, ratioScore, skipped } from '../core/check.js';
import { imageBlock } from '../tools/ai.js';

const GENERIC_LINK_TEXT = /^(clique aqui|clique|aqui|saiba mais|leia mais|veja mais|mais|link|click here|here|read more|learn more|more)$/i;
const CTA_TEXT = /(contato|fale|whats|agend|compr|assin|cadastr|solicit|orçamento|orcamento|comece|teste grátis|baixe|inscrev|reserv|contact|buy|sign up|get started|book|subscribe|download|try)/i;

const AiUsabilityReview = z.object({
  pages: z.array(z.object({
    url: z.string(),
    score: z.number().describe('0-100 overall usability of this page'),
    issues: z.array(z.object({
      area: z.enum(['hierarchy', 'navigation', 'cta', 'readability', 'trust', 'forms', 'mobile', 'clutter', 'feedback', 'other']),
      severity: z.enum(['high', 'medium', 'low']),
      problem: z.string(),
      suggestion: z.string()
    }))
  })),
  summary: z.string()
}).strict();

export default {
  id: 'usability',
  name: 'Usabilidade',
  async run({ pages, notFound, ai, config, log }) {
    const checks = [];
    const total = pages.length;

    const noNav = pages.filter((page) => !page.dom.hasNav && page.dom.links.filter((link) => link.internal).length < 3);
    checks.push(check({ id: 'ux-navigation', title: 'Navegação presente em todas as páginas', weight: 3, score: ratioScore(noNav.length, total), impact: 'high', effort: 'medium', pages: noNav.map((page) => page.url), recommendation: 'Mantenha um menu consistente (<nav>) com as seções principais em todas as páginas.' }));

    const home = pages[0];
    const ctas = home.dom.links.filter((link) => CTA_TEXT.test(link.text));
    checks.push(check({ id: 'ux-cta', title: 'Chamada para ação clara na página inicial', weight: 3, score: ctas.length ? 1 : 0, impact: 'high', effort: 'low', pages: ctas.length ? [] : [home.url], details: ctas.length ? `CTAs encontradas: ${ctas.slice(0, 3).map((link) => link.text).join(', ')}` : 'Nenhum link com ação clara (contato, comprar, agendar…) na página inicial.', recommendation: 'Coloque um botão de ação principal visível no topo da página inicial.' }));

    const genericPages = pages.filter((page) => page.dom.links.some((link) => GENERIC_LINK_TEXT.test(link.text.trim())));
    checks.push(check({ id: 'ux-link-text', title: 'Links com texto descritivo', weight: 2, score: ratioScore(genericPages.length, total), impact: 'low', effort: 'low', pages: genericPages.map((page) => page.url), details: 'Textos como "clique aqui" e "saiba mais" não dizem para onde o link leva.', recommendation: 'Escreva o destino no texto do link, por exemplo "Ver planos e preços".' }));

    if (notFound) {
      const custom = notFound.status === 404 && notFound.hasLinks;
      checks.push(check({ id: 'ux-404', title: 'Página 404 útil', weight: 2, score: custom ? 1 : notFound.status === 404 ? 0.5 : 0, impact: 'medium', effort: 'low', details: notFound.status === 404 ? (notFound.hasLinks ? '' : 'A página de erro não oferece caminho de volta.') : `Uma URL inexistente respondeu ${notFound.status}.`, recommendation: 'Crie uma página 404 com o menu, busca ou link para a página inicial.' }));
    }

    const noFavicon = pages.filter((page) => !page.dom.favicon);
    checks.push(check({ id: 'ux-favicon', title: 'Favicon definido', weight: 1, score: noFavicon.length ? 0 : 1, impact: 'low', effort: 'low', recommendation: 'Adicione um favicon para o site ser reconhecido nas abas e favoritos.' }));

    const noFooter = pages.filter((page) => !page.dom.hasFooter);
    checks.push(check({ id: 'ux-footer', title: 'Rodapé com informações de contato e institucionais', weight: 1, score: ratioScore(noFooter.length, total), impact: 'low', effort: 'low', pages: noFooter.map((page) => page.url), recommendation: 'Use um rodapé com contato, endereço, redes e links institucionais.' }));

    const longForms = pages.filter((page) => page.dom.forms.length && page.dom.fieldCount > 8);
    if (longForms.length) checks.push(check({ id: 'ux-form-length', title: 'Formulários curtos', weight: 1, score: ratioScore(longForms.length, total), impact: 'medium', effort: 'medium', pages: longForms.map((page) => page.url), recommendation: 'Peça só o essencial; cada campo a mais reduz conversões.' }));

    if (!ai.enabled) {
      checks.push(skipped('ux-ai', 'Avaliação visual por IA (hierarquia, CTA, clareza)', ai.reason, 5));
      return checks;
    }
    const withScreens = pages.filter((page) => page.screenshots?.desktop).slice(0, config.ai.maxPages);
    if (!withScreens.length) {
      checks.push(skipped('ux-ai', 'Avaliação visual por IA', 'Sem capturas de tela (precisa do navegador).', 5));
      return checks;
    }
    log('  IA: avaliando usabilidade pelas capturas de tela');
    const content = [];
    for (const page of withScreens) {
      content.push({ type: 'text', text: `URL: ${page.url}\nTITLE: ${page.dom.title}\nHEADINGS: ${page.dom.headings.slice(0, 15).map((heading) => `H${heading.level} ${heading.text}`).join(' | ')}\nDesktop screenshot:` });
      content.push(await imageBlock(page.screenshots.desktop));
      if (page.screenshots.mobile) {
        content.push({ type: 'text', text: 'Mobile screenshot:' });
        content.push(await imageBlock(page.screenshots.mobile));
      }
    }
    content.push({ type: 'text', text: 'Evaluate each page against usability heuristics (Nielsen, visual hierarchy, clarity of the main action, navigation, trust signals, mobile fit). Report only issues visible in the screenshots or headings.' });
    const review = await ai.structured({
      system: 'You are a senior UX reviewer. Write problems and suggestions in Brazilian Portuguese. Be specific about what you see.',
      content,
      schema: AiUsabilityReview
    });
    if (!review) {
      checks.push(skipped('ux-ai', 'Avaliação visual por IA', 'A IA não retornou resultado.', 5));
      return checks;
    }
    const mean = review.pages.reduce((sum, item) => sum + item.score, 0) / (review.pages.length || 1);
    const issues = review.pages.flatMap((item) => item.issues.map((issue) => `[${issue.severity}] ${item.url} (${issue.area}): ${issue.problem} → ${issue.suggestion}`));
    checks.push(check({ id: 'ux-ai', title: 'Avaliação visual de usabilidade (IA)', weight: 5, score: mean / 100, impact: 'high', effort: 'medium', pages: review.pages.filter((item) => item.score < 80).map((item) => item.url), items: issues, details: review.summary, source: 'ai', recommendation: 'Resolva primeiro os itens marcados como high.' }));
    return checks;
  }
};
