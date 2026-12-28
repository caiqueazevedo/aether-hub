import { IMPACT, EFFORT } from './check.js';

export function scoreCategory(checks) {
  const scored = checks.filter((item) => item.score !== null);
  const totalWeight = scored.reduce((sum, item) => sum + item.weight, 0);
  if (!totalWeight) return null;
  const value = scored.reduce((sum, item) => sum + item.weight * item.score, 0) / totalWeight;
  return Math.round(value * 100);
}

export function scoreOverall(categories, weights) {
  let weighted = 0;
  let total = 0;
  for (const category of categories) {
    if (category.score === null) continue;
    const weight = weights[category.id] ?? 0;
    weighted += category.score * weight;
    total += weight;
  }
  return total ? Math.round(weighted / total) : null;
}

export function grade(score) {
  if (score === null || score === undefined) return '-';
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'E';
}

export function buildImprovements(categories, weights) {
  const active = categories.filter((category) => category.score !== null);
  const totalCategoryWeight = active.reduce((sum, category) => sum + (weights[category.id] ?? 0), 0) || 1;
  const improvements = [];
  for (const category of active) {
    const scored = category.checks.filter((item) => item.score !== null);
    const checkWeight = scored.reduce((sum, item) => sum + item.weight, 0) || 1;
    const categoryShare = (weights[category.id] ?? 0) / totalCategoryWeight;
    for (const item of scored) {
      if (item.score >= 1) continue;
      const categoryGain = (100 * item.weight * (1 - item.score)) / checkWeight;
      const overallGain = categoryGain * categoryShare;
      const priority = (overallGain * IMPACT[item.impact]) / EFFORT[item.effort];
      improvements.push({
        category: category.id,
        categoryName: category.name,
        id: item.id,
        title: item.title,
        impact: item.impact,
        effort: item.effort,
        details: item.details,
        recommendation: item.recommendation,
        pages: item.pages,
        source: item.source,
        categoryGain: round(categoryGain),
        overallGain: round(overallGain),
        priority: round(priority)
      });
    }
  }
  return improvements.sort((a, b) => b.priority - a.priority);
}

function round(value) {
  return Math.round(value * 10) / 10;
}
