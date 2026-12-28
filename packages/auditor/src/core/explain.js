const round = (value) => Math.round(value * 10) / 10;

export function categoryShare(category, categories, weights) {
  const active = categories.filter((item) => item.score !== null);
  const total = active.reduce((sum, item) => sum + (weights[item.id] ?? 0), 0);
  if (!total || category.score === null) return 0;
  return (weights[category.id] ?? 0) / total;
}

export function howToReach100(item) {
  if (item.score === null) return 'Não entrou na nota: a verificação não pôde ser feita nesta execução.';
  if (item.score >= 1) return 'Nada a fazer: passou.';
  const parts = [];
  if (item.details) parts.push(item.details.trim().replace(/\.?$/, '.'));
  parts.push(item.recommendation ? item.recommendation.trim().replace(/\.?$/, '.') : `Corrija o que fez "${item.title}" falhar nas páginas e itens listados.`);
  return parts.join(' ');
}

export function explainCategory(category, categories, weights) {
  const scored = category.checks.filter((item) => item.score !== null);
  const skipped = category.checks.length - scored.length;
  const totalWeight = scored.reduce((sum, item) => sum + item.weight, 0);
  const share = categoryShare(category, categories, weights);
  for (const item of category.checks) {
    if (item.score === null || !totalWeight) {
      item.lost = 0;
      item.lostOverall = 0;
    } else {
      item.lost = round((100 * item.weight * (1 - item.score)) / totalWeight);
      item.lostOverall = round(item.lost * share);
    }
    item.weightShare = item.score === null || !totalWeight ? 0 : round((100 * item.weight) / totalWeight);
    item.toReach100 = howToReach100(item);
  }
  const losing = scored.filter((item) => item.score < 1).sort((a, b) => b.lost - a.lost);
  return {
    weight: weights[category.id] ?? 0,
    share: round(share * 100),
    missing: {
      points: category.score === null ? null : 100 - category.score,
      checks: losing.map((item) => ({ id: item.id, title: item.title, lost: item.lost, lostOverall: item.lostOverall })),
      skipped
    }
  };
}
