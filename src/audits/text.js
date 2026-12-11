import { z } from 'zod';
import { check, ratioScore, skipped, thresholdScore } from '../core/check.js';

const PLACEHOLDER = /lorem ipsum|dolor sit amet|texto de exemplo|seu texto aqui|\[object Object\]/i;
const PLACEHOLDER_EXACT = /\bTODO\b|\bFIXME\b|\bundefined\b|\bnull\b|\bNaN\b/;

const AiTextReview = z.object({
  pages: z.array(z.object({
    url: z.string(),
    clarity: z.number().describe('0-100, how clear and easy to understand the copy is'),
    correctness: z.number().describe('0-100, spelling and grammar correctness'),
    persuasion: z.number().describe('0-100, how well the copy explains value and leads to action'),
    issues: z.array(z.object({
      kind: z.enum(['grammar', 'spelling', 'clarity', 'tone', 'consistency', 'cta', 'other']),
      severity: z.enum(['high', 'medium', 'low']),
      excerpt: z.string(),
      suggestion: z.string()
    }))
  })),
  summary: z.string()
}).strict();

export default {
  id: 'text',
  name: 'Texto',
  async run({ pages, ai, config, log }) {
    const checks = [];
    const contentPages = pages.filter((page) => page.dom.text);
    if (!contentPages.length) return [skipped('text-none', 'Texto', 'Nenhum texto encontrado.')];
    const stats = contentPages.map((page) => ({ page, ...analyze(page.dom.text, page.dom.paragraphs, page.dom.lang) }));

    const thin = stats.filter((item) => item.words < 150);
    checks.push(check({ id: 'text-thin', title: 'Conteúdo suficiente por página (150+ palavras)', weight: 2, score: ratioScore(thin.length, stats.length), impact: 'medium', effort: 'high', pages: thin.map((item) => item.page.url), details: `${thin.length} páginas com pouco texto.`, recommendation: 'Páginas importantes precisam explicar o assunto com profundidade; junte ou amplie as páginas rasas.' }));

    const readable = stats.filter((item) => item.words >= 50);
    if (readable.length) {
      const mean = readable.reduce((sum, item) => sum + item.readability, 0) / readable.length;
      const hard = readable.filter((item) => item.readability < 40);
      checks.push(check({ id: 'text-readability', title: 'Legibilidade (índice Flesch)', weight: 3, score: thresholdScore(mean, 55, 25), impact: 'medium', effort: 'medium', pages: hard.map((item) => item.page.url), details: `Índice médio ${Math.round(mean)} (acima de 50 é fácil de ler). Frases com ${Math.round(readable.reduce((sum, item) => sum + item.wordsPerSentence, 0) / readable.length)} palavras em média.`, recommendation: 'Use frases curtas (até 20 palavras), palavras simples e voz ativa.' }));
      const longSentences = readable.filter((item) => item.longSentenceRatio > 0.25);
      checks.push(check({ id: 'text-long-sentences', title: 'Poucas frases longas (mais de 30 palavras)', weight: 1, score: ratioScore(longSentences.length, readable.length), impact: 'low', effort: 'medium', pages: longSentences.map((item) => item.page.url), recommendation: 'Quebre frases longas em duas ou mais.' }));
    }

    const walls = stats.filter((item) => item.longParagraphs > 0);
    checks.push(check({ id: 'text-paragraphs', title: 'Parágrafos curtos (até 120 palavras)', weight: 1, score: ratioScore(walls.length, stats.length), impact: 'low', effort: 'low', pages: walls.map((item) => item.page.url), recommendation: 'Divida parágrafos longos e use listas e subtítulos para facilitar a leitura.' }));

    const placeholders = stats.filter((item) => item.placeholder);
    checks.push(check({ id: 'text-placeholder', title: 'Sem texto provisório ou de erro visível', weight: 4, score: ratioScore(placeholders.length, stats.length), impact: 'high', effort: 'low', pages: placeholders.map((item) => item.page.url), items: placeholders.map((item) => `${item.page.url}: "${item.placeholder}"`), details: `${placeholders.length} páginas com lorem ipsum, TODO, undefined ou similar.`, recommendation: 'Troque os textos provisórios e corrija valores que aparecem como undefined/null.' }));

    const shouting = stats.filter((item) => item.capsRatio > 0.1);
    checks.push(check({ id: 'text-caps', title: 'Sem excesso de MAIÚSCULAS', weight: 1, score: ratioScore(shouting.length, stats.length), impact: 'low', effort: 'low', pages: shouting.map((item) => item.page.url), recommendation: 'Evite blocos de texto em caixa alta; use CSS text-transform só em rótulos curtos.' }));

    const paragraphOwners = new Map();
    for (const page of contentPages) for (const paragraph of new Set(page.dom.paragraphs.filter((text) => text.split(/\s+/).length >= 25))) {
      if (!paragraphOwners.has(paragraph)) paragraphOwners.set(paragraph, []);
      paragraphOwners.get(paragraph).push(page.url);
    }
    const duplicated = [...paragraphOwners.values()].filter((owners) => owners.length > 1);
    const duplicatedPages = [...new Set(duplicated.flat())];
    if (contentPages.length > 1) {
      checks.push(check({ id: 'text-duplicate', title: 'Sem parágrafos repetidos entre páginas', weight: 2, score: ratioScore(duplicatedPages.length, contentPages.length), impact: 'medium', effort: 'medium', pages: duplicatedPages, details: `${duplicated.length} parágrafos longos aparecem em mais de uma página.`, recommendation: 'Escreva texto próprio para cada página; conteúdo duplicado enfraquece o SEO.' }));
    }

    if (!ai.enabled) {
      checks.push(skipped('text-ai', 'Revisão de texto por IA (gramática, clareza, persuasão)', ai.reason, 4));
      return checks;
    }
    log('  IA: revisando textos');
    const sample = contentPages.slice(0, config.ai.maxPages);
    const review = await ai.structured({
      system: 'You are a senior copy editor and conversion copywriter reviewing website copy. Review in the language of the copy. Write issues and suggestions in Brazilian Portuguese. Quote excerpts exactly as they appear. Be strict but fair; only report real problems.',
      content: [{ type: 'text', text: sample.map((page) => `URL: ${page.url}\nTITLE: ${page.dom.title}\n---\n${page.dom.text.slice(0, 6000)}`).join('\n\n=====\n\n') }],
      schema: AiTextReview
    });
    if (!review) {
      checks.push(skipped('text-ai', 'Revisão de texto por IA', 'A IA não retornou resultado.', 4));
      return checks;
    }
    const mean = (field) => review.pages.reduce((sum, item) => sum + item[field], 0) / (review.pages.length || 1);
    const issuesOf = (kinds) => review.pages.flatMap((item) => item.issues.filter((issue) => kinds.includes(issue.kind)).map((issue) => ({ ...issue, url: item.url })));
    const format = (issue) => `[${issue.severity}] ${issue.url}: "${issue.excerpt}" → ${issue.suggestion}`;
    const correctnessIssues = issuesOf(['grammar', 'spelling']);
    const clarityIssues = issuesOf(['clarity', 'consistency', 'tone', 'other']);
    const ctaIssues = issuesOf(['cta']);
    checks.push(check({ id: 'text-ai-correctness', title: 'Ortografia e gramática', weight: 4, score: mean('correctness') / 100, impact: 'high', effort: 'low', pages: [...new Set(correctnessIssues.map((issue) => issue.url))], items: correctnessIssues.map(format), details: `${correctnessIssues.length} problemas encontrados pela IA.`, source: 'ai', recommendation: 'Corrija os trechos apontados.' }));
    checks.push(check({ id: 'text-ai-clarity', title: 'Clareza e consistência do texto', weight: 3, score: mean('clarity') / 100, impact: 'medium', effort: 'medium', pages: [...new Set(clarityIssues.map((issue) => issue.url))], items: clarityIssues.map(format), details: review.summary, source: 'ai', recommendation: 'Reescreva os trechos apontados com linguagem direta.' }));
    checks.push(check({ id: 'text-ai-persuasion', title: 'Proposta de valor e chamadas para ação', weight: 3, score: mean('persuasion') / 100, impact: 'medium', effort: 'medium', pages: [...new Set(ctaIssues.map((issue) => issue.url))], items: ctaIssues.map(format), source: 'ai', recommendation: 'Deixe claro o benefício e o próximo passo em cada página.' }));
    return checks;
  }
};

export function analyze(text, paragraphs = [], lang = 'pt') {
  const words = text.match(/[\p{L}\p{N}'’-]+/gu) ?? [];
  const sentences = text.split(/[.!?…]+[\s\n]+|\n{2,}/).map((sentence) => sentence.trim()).filter((sentence) => /[\p{L}]/u.test(sentence));
  const sentenceLengths = sentences.map((sentence) => (sentence.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length);
  const syllables = words.reduce((sum, word) => sum + countSyllables(word), 0);
  const wordsPerSentence = words.length / Math.max(1, sentences.length);
  const syllablesPerWord = syllables / Math.max(1, words.length);
  const english = /^en/i.test(lang || '');
  const readability = english ? 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord : 248.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;
  const letters = text.match(/\p{L}/gu) ?? [];
  const upper = text.match(/\p{Lu}/gu) ?? [];
  const capsWords = words.filter((word) => word.length > 3 && word === word.toUpperCase() && /\p{L}/u.test(word));
  return {
    words: words.length,
    sentences: sentences.length,
    wordsPerSentence,
    readability: Math.max(0, Math.min(100, readability)),
    longSentenceRatio: sentenceLengths.filter((length) => length > 30).length / Math.max(1, sentenceLengths.length),
    longParagraphs: paragraphs.filter((paragraph) => paragraph.split(/\s+/).length > 120).length,
    capsRatio: words.length > 30 ? capsWords.length / words.length : 0,
    upperRatio: upper.length / Math.max(1, letters.length),
    placeholder: PLACEHOLDER.exec(text)?.[0] ?? PLACEHOLDER_EXACT.exec(text)?.[0] ?? null
  };
}

function countSyllables(word) {
  const groups = word.toLowerCase().match(/[aeiouyáéíóúâêôãõàüï]+/g);
  return Math.max(1, groups ? groups.length : 1);
}
