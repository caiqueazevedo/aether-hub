import { check, ratioScore, skipped } from '../core/check.js';

export default {
  id: 'mobile',
  name: 'Mobile',
  async run({ pages, lighthouse }) {
    const checks = [];
    const total = pages.length;
    const noViewport = pages.filter((page) => !/width\s*=\s*device-width/i.test(page.dom.viewport || ''));
    checks.push(check({ id: 'mobile-viewport', title: 'Meta viewport responsivo', weight: 5, score: ratioScore(noViewport.length, total), impact: 'critical', effort: 'low', pages: noViewport.map((page) => page.url), recommendation: 'Adicione <meta name="viewport" content="width=device-width, initial-scale=1">.' }));
    const zoomBlocked = pages.filter((page) => /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(page.dom.viewport || ''));
    checks.push(check({ id: 'mobile-zoom', title: 'Zoom não bloqueado', weight: 2, score: ratioScore(zoomBlocked.length, total), impact: 'medium', effort: 'low', pages: zoomBlocked.map((page) => page.url), recommendation: 'Remova user-scalable=no e maximum-scale=1.' }));

    const measured = pages.filter((page) => page.mobile && !page.mobile.error);
    if (!measured.length) {
      checks.push(skipped('mobile-layout', 'Layout no celular (rolagem lateral, toque, fonte)', 'Precisa do navegador para medir o layout.', 6));
    } else {
      const overflow = measured.filter((page) => page.mobile.overflowPx > 5);
      checks.push(check({ id: 'mobile-overflow', title: 'Sem rolagem horizontal no celular', weight: 4, score: ratioScore(overflow.length, measured.length), impact: 'high', effort: 'medium', pages: overflow.map((page) => page.url), items: overflow.map((page) => `${page.url}: ${page.mobile.overflowPx}px além da tela`), recommendation: 'Encontre o elemento mais largo que a tela (imagens, tabelas, textos longos) e limite com max-width: 100%.' }));
      const targets = measured.reduce((sum, page) => sum + page.mobile.tapTargets, 0);
      const small = measured.reduce((sum, page) => sum + page.mobile.smallTapTargets, 0);
      const belowRecommended = measured.reduce((sum, page) => sum + page.mobile.belowRecommendedTapTargets, 0);
      checks.push(check({ id: 'mobile-tap-targets', title: 'Áreas de toque com pelo menos 24px', weight: 4, score: targets ? Math.max(0, 1 - (small / targets) * 3) : 1, impact: 'high', effort: 'low', pages: measured.filter((page) => page.mobile.smallTapTargets > 0).map((page) => page.url), items: measured.flatMap((page) => page.mobile.smallTapExamples.map((label) => `${page.url}: "${label}"`)).slice(0, 20), details: `${small} de ${targets} elementos clicáveis menores que 24px (WCAG 2.5.8).`, recommendation: 'Aumente botões e links para pelo menos 24×24px (ideal 44×44px) com espaço entre eles.' }));
      checks.push(check({ id: 'mobile-tap-recommended', title: 'Áreas de toque confortáveis (44px)', weight: 1, score: targets ? 1 - belowRecommended / targets : 1, impact: 'low', effort: 'medium', details: `${belowRecommended} de ${targets} elementos abaixo de 44px.` }));
      const textElements = measured.reduce((sum, page) => sum + page.mobile.textElements, 0);
      const smallText = measured.reduce((sum, page) => sum + page.mobile.smallTextElements, 0);
      checks.push(check({ id: 'mobile-font-size', title: 'Texto legível no celular (12px ou mais)', weight: 3, score: textElements ? Math.max(0, 1 - (smallText / textElements) * 4) : 1, impact: 'medium', effort: 'low', pages: measured.filter((page) => page.mobile.smallTextElements > 0).map((page) => page.url), details: `${smallText} de ${textElements} blocos de texto abaixo de 12px.`, recommendation: 'Use fonte base de 16px no celular.' }));
    }
    const lhMobile = lighthouse.filter((result) => typeof result.categories?.performance === 'number');
    if (lhMobile.length && lhMobile[0].formFactor !== 'desktop') {
      const mean = lhMobile.reduce((sum, result) => sum + result.categories.performance, 0) / lhMobile.length;
      checks.push(check({ id: 'mobile-performance', title: 'Velocidade em celular (Lighthouse mobile)', weight: 3, score: mean / 100, impact: 'high', effort: 'medium', details: `Média ${Math.round(mean)}/100 em conexão e CPU de celular simuladas.`, source: 'lighthouse' }));
    }
    return checks;
  }
};
