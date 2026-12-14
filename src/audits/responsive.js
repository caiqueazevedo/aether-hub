import { skipped } from '../core/check.js';
import { analyzeResponsive, RESPONSIVE_CHECKS } from '../responsive/analyze.js';

export default {
  id: 'responsive',
  name: 'Responsividade',
  async run({ responsive, origin }) {
    if (!responsive?.results?.length) {
      const reason = responsive?.reason ?? 'Precisa do navegador para medir o layout em cada tela.';
      return { checks: RESPONSIVE_CHECKS.map((definition) => skipped(definition.id, definition.title, reason, definition.weight)), data: null };
    }
    return analyzeResponsive({ ...responsive, origin });
  }
};
