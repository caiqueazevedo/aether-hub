export const IMPACT = { critical: 4, high: 3, medium: 2, low: 1 };
export const EFFORT = { low: 1, medium: 2, high: 3 };

export function check({
  id,
  title,
  weight = 1,
  score,
  impact = 'medium',
  effort = 'medium',
  details = '',
  recommendation = '',
  pages = [],
  items = [],
  source = 'heuristic'
}) {
  const normalized = score === null || score === undefined ? null : Math.max(0, Math.min(1, Number(score)));
  return { id, title, weight, score: normalized, impact, effort, details, recommendation, pages: unique(pages), items, source };
}

export function skipped(id, title, reason, weight = 1) {
  return check({ id, title, weight, score: null, details: reason, source: 'skipped' });
}

export function ratioScore(bad, total) {
  if (!total) return 1;
  return 1 - bad / total;
}

export function thresholdScore(value, good, poor) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  if (good < poor) {
    if (value <= good) return 1;
    if (value >= poor) return 0;
    return 1 - (value - good) / (poor - good);
  }
  if (value >= good) return 1;
  if (value <= poor) return 0;
  return (value - poor) / (good - poor);
}

export function unique(list) {
  return [...new Set(list.filter(Boolean))];
}

export function pagesWhere(pages, predicate) {
  return pages.filter(predicate).map((page) => page.url);
}
