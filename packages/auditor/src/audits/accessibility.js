import { check, ratioScore } from '../core/check.js';
import { lighthouseAverage } from '../tools/lighthouse.js';

const IMPACT_WEIGHT = { critical: 5, serious: 4, moderate: 2, minor: 1 };
const IMPACT_MAP = { critical: 'critical', serious: 'high', moderate: 'medium', minor: 'low' };

export default {
  id: 'accessibility',
  name: 'Acessibilidade',
  async run({ pages, lighthouse }) {
    const checks = [];
    const total = pages.length;
    const axePages = pages.filter((page) => page.axe && !page.axe.error);

    if (axePages.length) {
      const rules = new Map();
      for (const page of axePages) {
        for (const violation of page.axe.violations) {
          if (!rules.has(violation.id)) rules.set(violation.id, { ...violation, pages: [], nodeCount: 0, targets: [] });
          const rule = rules.get(violation.id);
          rule.pages.push(page.url);
          rule.nodeCount += violation.nodes;
          rule.targets.push(...violation.targets);
        }
      }
      const totalViolations = [...rules.values()].reduce((sum, rule) => sum + IMPACT_WEIGHT[rule.impact ?? 'moderate'], 0);
      checks.push(check({ id: 'a11y-axe-summary', title: 'Violações WCAG detectadas pelo axe', weight: 6, score: Math.max(0, 1 - totalViolations / 40), impact: 'high', effort: 'medium', details: `${rules.size} regras violadas em ${axePages.length} páginas.`, source: 'axe', recommendation: 'Corrija as violações listadas, começando pelas críticas e sérias.' }));
      for (const rule of rules.values()) {
        checks.push(check({
          id: `a11y-${rule.id}`,
          title: rule.help,
          weight: IMPACT_WEIGHT[rule.impact ?? 'moderate'],
          score: ratioScore(rule.pages.length, axePages.length) * 0.7,
          impact: IMPACT_MAP[rule.impact ?? 'moderate'],
          effort: rule.nodeCount > 20 ? 'medium' : 'low',
          pages: rule.pages,
          items: [...new Set(rule.targets)].slice(0, 15),
          details: `${rule.nodeCount} elementos afetados. Referência: ${rule.helpUrl}`,
          source: 'axe'
        }));
      }
    } else {
      const noLang = pages.filter((page) => !page.dom.lang);
      checks.push(check({ id: 'a11y-lang', title: 'Idioma da página declarado', weight: 3, score: ratioScore(noLang.length, total), impact: 'high', effort: 'low', pages: noLang.map((page) => page.url), recommendation: 'Adicione lang no <html> para leitores de tela pronunciarem certo.' }));
      const unlabeled = pages.filter((page) => page.dom.unlabeledFields > 0);
      checks.push(check({ id: 'a11y-labels', title: 'Campos de formulário com rótulo', weight: 4, score: ratioScore(unlabeled.length, total), impact: 'high', effort: 'low', pages: unlabeled.map((page) => page.url), recommendation: 'Associe um <label for> a cada campo ou use aria-label.' }));
      const unnamed = pages.filter((page) => page.dom.buttonsWithoutName > 0);
      checks.push(check({ id: 'a11y-button-name', title: 'Botões com nome acessível', weight: 4, score: ratioScore(unnamed.length, total), impact: 'high', effort: 'low', pages: unnamed.map((page) => page.url), recommendation: 'Dê texto ou aria-label a botões que só têm ícone.' }));
      const noAlt = pages.filter((page) => page.dom.images.some((image) => image.alt === null && image.role !== 'presentation'));
      checks.push(check({ id: 'a11y-alt', title: 'Imagens com alternativa textual', weight: 4, score: ratioScore(noAlt.length, total), impact: 'high', effort: 'low', pages: noAlt.map((page) => page.url), recommendation: 'Adicione alt em todas as imagens.' }));
      const noMain = pages.filter((page) => !page.dom.hasMain);
      checks.push(check({ id: 'a11y-landmarks', title: 'Marcos de página (<main>, <nav>)', weight: 2, score: ratioScore(noMain.length, total), impact: 'medium', effort: 'low', pages: noMain.map((page) => page.url), recommendation: 'Envolva o conteúdo principal em <main> para navegação por leitor de tela.' }));
      const noTitle = pages.filter((page) => !page.dom.title);
      checks.push(check({ id: 'a11y-title', title: 'Título do documento', weight: 2, score: ratioScore(noTitle.length, total), impact: 'medium', effort: 'low', pages: noTitle.map((page) => page.url) }));
      const zoomBlocked = pages.filter((page) => /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(page.dom.viewport || ''));
      checks.push(check({ id: 'a11y-zoom', title: 'Zoom permitido no celular', weight: 3, score: ratioScore(zoomBlocked.length, total), impact: 'high', effort: 'low', pages: zoomBlocked.map((page) => page.url), recommendation: 'Remova user-scalable=no e maximum-scale=1 do viewport.' }));
    }

    const lhScore = lighthouseAverage(lighthouse, 'accessibility');
    if (lhScore !== null) checks.push(check({ id: 'a11y-lighthouse', title: 'Nota de acessibilidade do Lighthouse', weight: 5, score: lhScore / 100, impact: 'medium', effort: 'medium', details: `Média ${Math.round(lhScore)}/100.`, source: 'lighthouse' }));
    return checks;
  }
};
