import { z } from 'zod';
import type { Area } from './areas.ts';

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

/** A finding plus the area of the specialist who raised it — who gets it back if it must be fixed. */
export type AreaFinding = Finding & { area: Area };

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

export function reviewPrompt(input: {
  title: string;
  brief: string;
  planText: string;
  diff: string;
  verifyText: string;
  area: Area;
  globs: string[];
  /** The design check, for the Front-end when the task came with a design. */
  visual?: string;
}): string {
  return `# Review, as the ${input.area} specialist: ${input.title}

Focus on the changes in your area (${input.globs.join(', ')}). The rest of the
diff is there for context; flag it only when it breaks your area.

## Brief
${input.brief}

## Plan and acceptance criteria
${input.planText}

## Result of the project's checks
${input.verifyText}
${input.visual ? `\n${input.visual}\n` : ''}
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
