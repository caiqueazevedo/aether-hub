import { z } from 'zod';

export const Finding = z.object({
  file: z.string(),
  line: z.number().int().nullable(),
  severity: z.number().int().min(1).max(5),
  title: z.string(),
  scenario: z.string(),
});

export const Review = z.object({
  summary: z.string(),
  findings: z.array(Finding),
});

export type Finding = z.infer<typeof Finding>;
export type Review = z.infer<typeof Review>;

/** Given to the SDK as the reviewer's output format. */
export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'findings'],
  properties: {
    summary: { type: 'string', description: 'Two or three sentences on the state of the change.' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'line', 'severity', 'title', 'scenario'],
        properties: {
          file: { type: 'string' },
          line: { type: ['integer', 'null'] },
          severity: { type: 'integer', minimum: 1, maximum: 5 },
          title: { type: 'string' },
          scenario: { type: 'string', description: 'Concrete input or state that produces the wrong result.' },
        },
      },
    },
  },
} as const;

export function reviewPrompt(input: { title: string; brief: string; planText: string; diff: string; verifyText: string }): string {
  return `# Task: ${input.title}

## Brief
${input.brief}

## Plan and acceptance criteria
${input.planText}

## Result of the project's checks
${input.verifyText}

## Diff against the base branch
\`\`\`diff
${input.diff}
\`\`\`

Read any file you need for context. Return your review in the required format.`;
}

export function formatFindings(findings: Finding[]): string {
  if (!findings.length) return 'No findings.';
  return findings
    .map((f) => `- [severity ${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''} — ${f.title}\n  Scenario: ${f.scenario}`)
    .join('\n');
}
