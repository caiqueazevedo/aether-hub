import { z } from 'zod';

export const Plan = z.object({
  summary: z.string(),
  steps: z.array(z.string()),
  acceptance_criteria: z.array(z.string()),
  risks: z.array(z.string()),
});

export type Plan = z.infer<typeof Plan>;

export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'steps', 'acceptance_criteria', 'risks'],
  properties: {
    summary: { type: 'string' },
    steps: { type: 'array', items: { type: 'string' }, description: 'Ordered, concrete, naming files.' },
    acceptance_criteria: {
      type: 'array',
      items: { type: 'string' },
      description: 'Each one verifiable by a test or a command.',
    },
    risks: { type: 'array', items: { type: 'string' } },
  },
} as const;

/** A plan without acceptance criteria cannot be gated; the code refuses it rather than trusting it. */
export function validatePlan(raw: unknown): Plan {
  const plan = Plan.parse(raw);
  if (!plan.acceptance_criteria.some((c) => c.trim())) throw new Error('plano sem criterios de aceite');
  if (!plan.steps.length) throw new Error('plano sem passos');
  return plan;
}

export function planText(plan: Plan | null): string {
  if (!plan) return '_No separate plan: the task is small; plan it yourself before coding._';
  return `${plan.summary}

Steps:
${plan.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Acceptance criteria:
${plan.acceptance_criteria.map((c) => `- ${c}`).join('\n')}
${plan.risks.length ? `\nRisks:\n${plan.risks.map((r) => `- ${r}`).join('\n')}` : ''}`;
}

export function planPrompt(input: { title: string; brief: string; context: string | null }): string {
  return `# Task: ${input.title}

## Brief
${input.brief}

## Dossier: what the code graph says about this task
${input.context ?? '_No graph available for this repository._'}

Read what you need and return the plan in the required format.`;
}
