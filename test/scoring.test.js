import test from 'node:test';
import assert from 'node:assert/strict';
import { check, ratioScore, thresholdScore, skipped } from '../src/core/check.js';
import { scoreCategory, scoreOverall, buildImprovements, grade } from '../src/core/scoring.js';

test('ratioScore and thresholdScore stay between 0 and 1', () => {
  assert.equal(ratioScore(0, 10), 1);
  assert.equal(ratioScore(5, 10), 0.5);
  assert.equal(ratioScore(0, 0), 1);
  assert.equal(thresholdScore(1000, 2500, 4000), 1);
  assert.equal(thresholdScore(5000, 2500, 4000), 0);
  assert.ok(thresholdScore(3250, 2500, 4000) > 0 && thresholdScore(3250, 2500, 4000) < 1);
});

test('category score is a weighted mean that ignores skipped checks', () => {
  const checks = [check({ id: 'a', title: 'A', weight: 3, score: 1 }), check({ id: 'b', title: 'B', weight: 1, score: 0 }), skipped('c', 'C', 'sem dados', 5)];
  assert.equal(scoreCategory(checks), 75);
  assert.equal(scoreCategory([skipped('c', 'C', 'sem dados')]), null);
});

test('overall score weights categories and skips empty ones', () => {
  const categories = [{ id: 'seo', score: 80 }, { id: 'security', score: 40 }, { id: 'images', score: null }];
  assert.equal(scoreOverall(categories, { seo: 1, security: 1, images: 5 }), 60);
  assert.equal(grade(95), 'A');
  assert.equal(grade(30), 'E');
});

test('improvements are ranked by gain, impact and effort', () => {
  const categories = [
    { id: 'seo', name: 'SEO', score: 50, checks: [check({ id: 'cheap', title: 'Cheap', weight: 1, score: 0, impact: 'high', effort: 'low' }), check({ id: 'costly', title: 'Costly', weight: 1, score: 0, impact: 'high', effort: 'high' })] },
    { id: 'security', name: 'Segurança', score: 100, checks: [check({ id: 'ok', title: 'OK', weight: 1, score: 1 })] }
  ];
  const improvements = buildImprovements(categories, { seo: 1, security: 1 });
  assert.deepEqual(improvements.map((item) => item.id), ['cheap', 'costly']);
  assert.equal(improvements[0].categoryGain, 50);
  assert.equal(improvements[0].overallGain, 25);
});
