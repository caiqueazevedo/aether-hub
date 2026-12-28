import { z } from 'zod';
import { AREAS, type Area } from './areas.ts';

export const Plan = z.object({
  summary: z.string(),
  steps: z.array(z.object({ area: z.enum(AREAS), description: z.string() })),
  /** Which specialists work, in this order (back-end before the front-end that consumes it…). */
  order: z.array(z.enum(AREAS)),
  /** What the areas agree on: API shapes, events, file formats. Empty when one area does it all. */
  contracts: z.string(),
  acceptance_criteria: z.array(z.string()),
  risks: z.array(z.string()),
});

export type Plan = z.infer<typeof Plan>;

export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'steps', 'order', 'contracts', 'acceptance_criteria', 'risks'],
  properties: {
    summary: { type: 'string' },
    steps: {
      type: 'array',
      description: 'Concrete steps, each owned by one specialist area, naming files.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['area', 'description'],
        properties: { area: { type: 'string', enum: [...AREAS] }, description: { type: 'string' } },
      },
    },
    order: { type: 'array', items: { type: 'string', enum: [...AREAS] }, description: 'Areas in the order they should work, each once.' },
    contracts: { type: 'string', description: 'Interfaces between areas; empty string if none.' },
    acceptance_criteria: { type: 'array', items: { type: 'string' }, description: 'Each one verifiable by a test or a command.' },
    risks: { type: 'array', items: { type: 'string' } },
  },
} as const;

/**
 * A plan the code can execute: criteria to gate on, steps, and an order that
 * names each area with steps exactly once. Refused rather than trusted.
 */
export function validatePlan(raw: unknown): Plan {
  const plan = Plan.parse(raw);
  if (!plan.acceptance_criteria.some((c) => c.trim())) throw new Error('plano sem criterios de aceite');
  if (!plan.steps.length) throw new Error('plano sem passos');
  const order = [...new Set(plan.order)];
  const withSteps = new Set(plan.steps.map((s) => s.area));
  const missing = [...withSteps].filter((a) => !order.includes(a));
  // An area with steps but no turn in the order would never run; append it rather than lose the work.
  return { ...plan, order: [...order.filter((a) => withSteps.has(a)), ...missing] };
}

/** The plan as a specialist reads it: its own steps first, the others for context. */
export function planText(plan: Plan | null, area?: Area): string {
  if (!plan) return '_No separate plan: the task is small and yours alone; plan it yourself before coding._';
  const mine = area ? plan.steps.filter((s) => s.area === area) : plan.steps;
  const others = area ? plan.steps.filter((s) => s.area !== area) : [];
  return `${plan.summary}

${area ? `Your steps (${area}):` : 'Steps:'}
${mine.map((s, i) => `${i + 1}. ${area ? '' : `[${s.area}] `}${s.description}`).join('\n') || '- none'}
${others.length ? `\nOther specialists (context only, not yours to do):\n${others.map((s) => `- [${s.area}] ${s.description}`).join('\n')}\n` : ''}
Order of work: ${plan.order.join(' → ')}
${plan.contracts.trim() ? `\nContracts between areas:\n${plan.contracts}\n` : ''}
Acceptance criteria:
${plan.acceptance_criteria.map((c) => `- ${c}`).join('\n')}
${plan.risks.length ? `\nRisks:\n${plan.risks.map((r) => `- ${r}`).join('\n')}` : ''}`;
}

export function planPrompt(input: { title: string; brief: string; criteria: string[]; areas: Area[]; areaMap: string; context: string | null }): string {
  return `# Task: ${input.title}

## Brief
${input.brief}

## Acceptance criteria so far (from the Tasks sub-agent)
${input.criteria.map((c) => `- ${c}`).join('\n') || '- none yet: define them'}

## Areas the Tasks sub-agent expects
${input.areas.join(', ')}

## Who owns what in this repository
${input.areaMap}

## Dossier: what the code graph says about this task
${input.context ?? '_No graph available for this repository._'}

Plan the work across the specialists and return it in the required format.`;
}
