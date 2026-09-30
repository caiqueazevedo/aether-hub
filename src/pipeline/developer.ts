import { z } from 'zod';
import type { AreaRequest } from './areas.ts';
import { formatFindings, type Finding } from './reviewer.ts';

export function devPrompt(input: {
  taskId: string;
  title: string;
  brief: string;
  criteria: string[];
  planText: string;
  context: string | null;
  lessons: string | null;
  /** What other areas asked this one to change in its own files. */
  requests?: AreaRequest[];
  /** The design section, for the Front-end when the task came with one. */
  design?: string;
}): string {
  const requests = input.requests?.length ? `\n## Requests from other areas\n${formatRequests(input.requests)}\n` : '';
  return `# Task ${input.taskId}: ${input.title}

## Brief
${input.brief}

## Acceptance criteria
${input.criteria.map((c) => `- ${c}`).join('\n') || '- see the plan'}

## Plan
${input.planText}

## Dossier: what the code graph says about this task
${input.context ?? '_No graph available; use the explorer subagent to find your way._'}
${input.lessons ? `\n## Lessons from earlier tasks in this project\n${input.lessons}\n` : ''}${requests}${input.design ? `\n${input.design}\n` : ''}
## How to finish
1. Implement your part with tests for the behaviour you add or change.
2. Run the project's checks (see .claude/quality.json) and make them pass.
3. Commit your work with a conventional message. Do not push.
4. End with a short summary: what changed, which files, how it was verified.`;
}

export function fixPrompt(input: {
  iteration: number;
  failures: string | null;
  findings: Finding[];
  supervisorNote: string | null;
  /** The visual check's report, when the design did not match. */
  visual?: string | null;
}): string {
  return `# Round ${input.iteration} of fixes

Your previous work did not pass the gate. Fix what follows, keep what already
works, run the checks again, and commit.
${input.failures ? `\n## Failing checks\n${input.failures}\n` : ''}${input.visual ? `\n${input.visual}\n` : ''}${
    input.findings.length ? `\n## Review findings to address\n${formatFindings(input.findings)}\n` : ''
  }${input.supervisorNote ? `\n## Supervisor's note\n${input.supervisorNote}\n` : ''}
If a finding is wrong, do not change the code for it; explain why in your final message.`;
}

function formatRequests(requests: AreaRequest[]): string {
  return requests
    .map((r) => `The ${r.from} specialist could not change ${r.paths.map((p) => `\`${p}\``).join(', ')} (your area). Its summary:\n> ${r.note.trim().replace(/\n/g, '\n> ')}`)
    .join('\n\n');
}

/** A specialist asked to change its own files for another area that was refused them. */
export function requestPrompt(requests: AreaRequest[]): string {
  return `# Requests from other areas

${formatRequests(requests)}

Make the change these requests need, in your area, with tests for the behaviour.
Run the checks and commit. If a request is wrong, change nothing for it and say
why in your final message.`;
}

export const SupervisorVerdict = z.object({
  decision: z.enum(['deliver', 'fix']),
  reason: z.string(),
});

export type SupervisorVerdict = z.infer<typeof SupervisorVerdict>;

export const SUPERVISOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'reason'],
  properties: {
    decision: { type: 'string', enum: ['deliver', 'fix'] },
    reason: { type: 'string', description: 'If fix: exactly what must change.' },
  },
} as const;

export function supervisorPrompt(input: { title: string; brief: string; planText: string; findings: Finding[]; reviewSummary: string }): string {
  return `# Task: ${input.title}

## Brief
${input.brief}

## Plan and acceptance criteria
${input.planText}

## Checks
All of the project's checks pass.

## Review summary
${input.reviewSummary}

## Remaining findings
${formatFindings(input.findings)}

Decide: deliver as a draft pull request, or one more round of fixes.`;
}
