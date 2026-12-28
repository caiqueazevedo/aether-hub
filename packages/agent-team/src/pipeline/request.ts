import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { compilePolicy, makeCanUseTool, PROFILES } from '../agents/permissions.ts';
import { SECRET_RULES, TASKS_CLARIFY_PROMPT, TECH_LEAD_CLARIFY_PROMPT, teamAgents } from '../agents/roles.ts';
import type { AgentRunner, Role } from '../agents/runner.ts';
import { EventBuffer, toEvents } from '../agents/stream-to-events.ts';
import type { ProjectConfig, TeamConfig } from '../config.ts';
import type { Budget } from '../infra/budget.ts';
import { slugify } from '../infra/git.ts';
import type { BacklogRequest, HubDirectory, RefinedTask, RequestMessage, TeamHub } from '../infra/hub.ts';
import { RequestClosed } from '../infra/hub.ts';
import type { TaskStore } from '../tasks/store.ts';
import { AREAS, type Area, type AreaMap } from './areas.ts';
import { describeAreas, withDesign } from './refine.ts';
import { docLinks, docsSection, readDocs, readingNote } from './web-docs.ts';

// A request becomes board tasks through a conversation: the Tasks sub-agent
// reads it and asks, the Tech-lead answers, and only what neither can decide
// goes to the owner. Code counts the rounds, holds the budget, validates the
// tasks and writes everything to the hub; the models only read and talk.

const oneToFive = (n: number) => Math.min(5, Math.max(1, Math.round(n)));

const ClarifiedTask = z.object({
  title: z.string().trim().min(3).max(120),
  brief: z.string().trim().min(1),
  areas: z.array(z.string()).transform((list) => [...new Set(list)].filter((a) => (AREAS as readonly string[]).includes(a))),
  complexity: z.number().transform(oneToFive),
  acceptance_criteria: z.array(z.string().trim()).transform((list) => list.filter(Boolean)),
  design: z.array(z.string().trim()).default([]),
});

export const TasksTurn = z.object({
  ready: z.boolean(),
  questions: z.array(z.string().trim()).transform((list) => list.filter(Boolean).slice(0, 5)),
  tasks: z.array(ClarifiedTask),
});

export type TasksTurn = z.infer<typeof TasksTurn>;

export const TASKS_TURN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ready', 'questions', 'tasks'],
  properties: {
    ready: { type: 'boolean', description: 'True when the tasks below can be worked on without asking anything else.' },
    questions: { type: 'array', items: { type: 'string' }, description: 'For the tech lead, only when not ready. At most five.' },
    tasks: {
      type: 'array',
      description: 'Only when ready. One per deliverable that deserves its own pull request.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'brief', 'areas', 'complexity', 'acceptance_criteria', 'design'],
        properties: {
          title: { type: 'string', description: 'Portuguese (pt-BR), imperative, at most 80 characters.' },
          brief: { type: 'string' },
          areas: { type: 'array', items: { type: 'string', enum: [...AREAS] } },
          complexity: { type: 'integer', minimum: 1, maximum: 5 },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
          design: {
            type: 'array',
            items: { type: 'string' },
            description: "References from the owner's design this task implements, copied exactly; empty when it implements none.",
          },
        },
      },
    },
  },
} as const;

export const LeadTurn = z.object({
  answers: z.array(z.object({ question: z.string(), answer: z.string().trim() })),
  owner_question: z.string().trim(),
});

export type LeadTurn = z.infer<typeof LeadTurn>;

export const LEAD_TURN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answers', 'owner_question'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'answer'],
        properties: { question: { type: 'string' }, answer: { type: 'string', description: 'Empty when only the owner can decide.' } },
      },
    },
    owner_question: { type: 'string', description: 'Empty when you answered everything; otherwise the one question for the owner.' },
  },
} as const;

const SPEAKER: Record<RequestMessage['author'], string> = { owner: 'Owner', tasks: 'Tasks', 'tech-lead': 'Tech lead', system: 'System' };

export function conversationText(messages: RequestMessage[]): string {
  if (!messages.length) return '(nothing said yet)';
  return messages.map((m) => `- ${SPEAKER[m.author]} (${m.kind}): ${m.text}`).join('\n');
}

export function tasksPrompt(input: {
  request: BacklogRequest;
  messages: RequestMessage[];
  areaMap: string;
  board: string[];
  feedback: string;
  /** The linked documentation, read by the orchestrator (docsSection). */
  docs?: string;
}): string {
  const { request } = input;
  return `# Request ${request.id}: ${request.title}
Project: ${request.project} · priority ${request.priority}

${request.brief.trim() || '(the owner wrote no details)'}
${input.docs ?? ''}
## Conversation so far
${conversationText(input.messages)}

## Who owns what in this repository
${input.areaMap}

## Already on the board (do not repeat)
${input.board.length ? input.board.map((t) => `- ${t}`).join('\n') : '- (empty)'}
${designSection(request)}${input.feedback ? `\n## Fix this from your last answer\n${input.feedback}\n` : ''}
Read what you need, then answer in the required format: the tasks, or your questions for the tech lead.`;
}

/** The owner's design, for the prompts: references to hand to the task that implements them. */
function designSection(request: BacklogRequest): string {
  const refs = request.design ?? [];
  if (!refs.length) return '';
  const widths = request.designViewports?.length ? `\nWidths to render an HTML design at: ${request.designViewports.join(', ')}.` : '';
  return `
## Design the owner attached (the front-end specialist implements it pixel perfect)
${refs.map((r) => `- ${r}`).join('\n')}${widths}
A design is one deliverable: it is checked screen by screen against its final state, so a
redesign is never split. Put each reference, exactly as written, in the design list of ONE
task (the one with the front-end area); every reference goes to some task; never invent one.
`;
}

export function leadPrompt(input: { request: BacklogRequest; messages: RequestMessage[]; questions: string[]; docs?: string }): string {
  return `# Request ${input.request.id}: ${input.request.title}

${input.request.brief.trim() || '(the owner wrote no details)'}
${input.docs ?? ''}${designSection(input.request)}
## Conversation so far
${conversationText(input.messages)}

## The tasks sub-agent asks you
${input.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}

Answer each question, reading the repository where it helps. Leave an answer empty
only when the owner must decide, and then ask him in owner_question.`;
}

/**
 * What the code accepts as board tasks. A task without area or criteria goes
 * back to Tasks as feedback; one already on the board is dropped.
 */
export function judgeTasks(
  tasks: TasksTurn['tasks'],
  board: { id: string; title: string }[],
  priority: number,
  design: { refs: string[]; viewports: string[] } = { refs: [], viewports: [] },
) {
  const onBoard = new Map(board.map((t) => [slugify(t.title, 120), t.id]));
  const known = new Set(design.refs);
  const problems: string[] = [];
  const duplicates: { title: string; id: string }[] = [];
  const accepted: RefinedTask[] = [];
  for (const t of tasks) {
    if (!t.areas.length) problems.push(`"${t.title}" has no area: say which specialist changes files for it.`);
    if (!t.acceptance_criteria.length) problems.push(`"${t.title}" has no acceptance criteria.`);
    const invented = t.design.filter((r) => !known.has(r));
    if (invented.length) problems.push(`"${t.title}" lists design that is not in the request: ${invented.join(', ')}. Copy the references exactly as listed.`);
    const dup = onBoard.get(slugify(t.title, 120));
    if (dup) {
      duplicates.push({ title: t.title, id: dup });
      continue;
    }
    accepted.push({
      title: t.title,
      brief: t.brief,
      areas: t.areas,
      criteria: t.acceptance_criteria,
      complexity: t.complexity,
      priority,
      design: [...new Set(t.design.filter((r) => known.has(r)))],
      designViewports: [],
    });
  }
  // Nothing the owner attached is lost: code places what the model left out when there is one obvious task for it.
  const placed = new Set(accepted.flatMap((t) => t.design));
  const left = design.refs.filter((r) => !placed.has(r));
  if (left.length && accepted.length) {
    const front = accepted.filter((t) => t.areas.includes('front-end'));
    const target = front.length === 1 ? front[0] : accepted.length === 1 ? accepted[0] : null;
    if (target) target.design.push(...left);
    else problems.push(`The owner's design must go to the task that implements it; not placed: ${left.join(', ')}.`);
  }
  // A design is one deliverable, checked against its final screens: split across tasks, none of them could pass.
  const holders = new Map<string, string[]>();
  for (const t of accepted) for (const ref of t.design) holders.set(ref, [...(holders.get(ref) ?? []), t.title]);
  for (const [ref, titles] of holders) {
    if (titles.length > 1) {
      problems.push(`The design ${ref} is in ${titles.length} tasks (${titles.join(', ')}): a design is one deliverable, checked against its final screens; put it in ONE task.`);
    }
  }
  for (const t of accepted.filter((a) => a.design.length)) {
    t.areas = withDesign(t.areas as Area[], true);
    t.designViewports = design.viewports;
  }
  if (!tasks.length) problems.push('ready=true needs at least one task.');
  return { problems, duplicates, accepted };
}

export type RequestOutcome =
  | { kind: 'refined'; tasks: string[] }
  | { kind: 'asked'; question: string }
  | { kind: 'failed'; reason: string }
  /** The owner cancelled it mid-conversation, or another run holds it. */
  | { kind: 'closed'; reason: string }
  /** Nothing was claimed: the Tech-lead is paused or off, or the day's budget is spent. */
  | { kind: 'paused'; reason: string };

export interface RequestDeps {
  config: TeamConfig;
  runner: AgentRunner;
  hubs: HubDirectory;
  team: TeamHub;
  tasks: TaskStore;
  budget: Budget;
  /** Where each request's spend is kept, across the owner's answers. */
  stateDir: string;
  log: (msg: string) => void;
  now?: () => number;
  /** For the linked documentation; replaced in tests. */
  fetch?: typeof fetch;
}

class RequestSpend {
  private readonly file: string;
  constructor(dir: string, id: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, `request-${id}.json`);
  }
  get usd(): number {
    try {
      return (JSON.parse(readFileSync(this.file, 'utf8')) as { usd: number }).usd;
    } catch {
      return 0;
    }
  }
  add(usd: number) {
    if (usd > 0) writeFileSync(this.file, JSON.stringify({ usd: this.usd + usd }));
  }
}

class Halt extends Error {
  constructor(readonly outcome: RequestOutcome) {
    super(outcome.kind);
  }
}

/**
 * Details one request with the Tech-lead and writes its tasks to the board.
 * Resumable by construction: the conversation lives in the hub, so a request
 * the owner answered starts a new round with everything said before.
 */
export async function refineRequest(request: BacklogRequest, deps: RequestDeps): Promise<RequestOutcome> {
  const { config, team, budget, log } = deps;
  const agents = teamAgents(config.hub.agentSlug);
  const techHub = deps.hubs(agents['tech-lead'].slug);

  const { desiredState } = await techHub.control();
  if (desiredState !== 'online') return { kind: 'paused', reason: `Tech-lead ${desiredState === 'off' ? 'desligado' : 'pausado'}` };
  const day = budget.limitHit(0);
  if (day?.kind === 'day') return { kind: 'paused', reason: day.reason };

  const detail = await team.claim(request.id);
  if (!detail) return { kind: 'closed', reason: 'outro run pegou o pedido, ou ele ja nao espera a equipe' };
  log(`${request.id}: Tasks detalhando "${request.title}"`);

  const project: ProjectConfig | undefined = config.projects[request.project];
  if (!project) {
    const reason = `o projeto "${request.project}" nao esta no team.config.ts (${Object.keys(config.projects).join(', ')})`;
    await team.fail(request.id, reason);
    return { kind: 'failed', reason };
  }

  const spend = new RequestSpend(deps.stateDir, request.id);
  const map: AreaMap = { areas: project.areas, shared: project.shared };
  const policy = compilePolicy(config.bash.allow, config.bash.deny);
  const messages = [...detail.messages];
  const now = deps.now ?? Date.now;

  const say = async (author: 'tasks' | 'tech-lead' | 'system', kind: RequestMessage['kind'], text: string) => {
    await team.say(request.id, { author, kind, text });
    messages.push({ id: -messages.length, author, kind, text, at: now() });
  };

  /** Room for one more run: the request's own cap, then the day's. */
  const room = () => {
    const left = Math.min(config.budget.perRequestUsd - spend.usd, budget.available(0));
    if (left > 0) return left;
    if (budget.limitHit(0)?.kind === 'day') throw new Halt({ kind: 'paused', reason: budget.exhausted(0)! });
    throw new Halt({ kind: 'failed', reason: `teto do pedido atingido (US$ ${config.budget.perRequestUsd}) sem fechar as tarefas` });
  };

  const talk = async <T>(role: Role, purpose: string, opts: { model: string; system: string; prompt: string; schema: Record<string, unknown>; parse: (raw: unknown) => T; round: number }) => {
    const hub = deps.hubs(agents[role].slug);
    const run = { externalId: `${request.id}:${purpose}:${messages.length}`, title: `[${purpose}] ${request.id} · ${request.title}` };
    const buffer = new EventBuffer((events) => hub.send(run, events));
    await hub.send({ ...run, status: 'running' }, [{ type: 'stage', message: `${agents[role].name}: ${purpose} ${request.id} (rodada ${opts.round})` }]);
    let result;
    try {
      result = await deps.runner.run({
        role,
        purpose,
        model: opts.model,
        effort: 'low',
        systemAppend: opts.system,
        prompt: opts.prompt,
        cwd: project.repo,
        allowedTools: [],
        disallowedTools: SECRET_RULES,
        outputSchema: opts.schema,
        maxBudgetUsd: room(),
        maxTurns: role === 'tasks' ? config.maxTurns.tasks : config.maxTurns.techLead,
        signal: new AbortController().signal,
        canUseTool: makeCanUseTool({ profile: PROFILES.readOnly(role), root: project.repo, policy, log: () => {} }),
        onMessage: (m) => buffer.push(...toEvents(m, project.repo)),
      });
    } finally {
      await buffer.close();
    }
    spend.add(result.sessionCostUsd);
    budget.record(result.sessionCostUsd);
    const usage = { costUsd: result.sessionCostUsd };
    if (result.isError || result.subtype !== 'success' || result.structured == null) {
      const why = `${result.errorKind ?? result.subtype}${result.text ? `: ${result.text.slice(0, 200)}` : ''}`;
      await hub.send({ ...run, status: 'failed', addUsage: usage, summary: why.slice(0, 300) }, []);
      throw new Halt({ kind: 'failed', reason: `${agents[role].name} nao respondeu (${why})` });
    }
    await hub.send({ ...run, status: 'done', addUsage: usage }, []);
    return opts.parse(result.structured);
  };

  try {
    // The agents have no internet: code reads the documentation the owner linked, once per request, and says so in the conversation.
    const ownerText = [request.brief, ...messages.filter((m) => m.author === 'owner').map((m) => m.text)].join('\n');
    const links = docLinks(ownerText, config.webDocs.domains);
    const reading = links.length
      ? await readDocs(links, { cacheDir: join(deps.stateDir, 'web-docs'), maxChars: config.webDocs.maxChars, fetch: deps.fetch })
      : { docs: [], failures: [] };
    const docs = docsSection(reading.docs);
    if (links.length) await say('system', 'note', readingNote(reading.docs, reading.failures));

    let feedback = '';
    let lastQuestions: string[] = [];
    for (let round = 1; round <= config.refineRounds; round++) {
      const board = await deps.tasks.list();
      const turn = await talk('tasks', 'detalhar', {
        model: config.models.sonnet,
        system: TASKS_CLARIFY_PROMPT,
        prompt: tasksPrompt({
          request,
          messages,
          areaMap: describeAreas(map),
          board: board.map((t) => `${t.meta.id} ${t.meta.title} (${t.meta.status})`),
          feedback,
          docs,
        }),
        schema: TASKS_TURN_SCHEMA,
        parse: (raw) => TasksTurn.parse(raw),
        round,
      });

      if (turn.ready || !turn.questions.length) {
        const judged = judgeTasks(turn.tasks, board.map((t) => ({ id: t.meta.id, title: t.meta.title })), request.priority, {
          refs: request.design ?? [],
          viewports: request.designViewports ?? [],
        });
        if (!judged.problems.length && judged.accepted.length) {
          const created = await team.createTasks(request.id, judged.accepted);
          const ids = created.map((t) => t.id);
          await techHub.send({ externalId: `${request.id}:tarefas`, title: `${request.id} · ${request.title}`, status: 'done' }, [
            { type: 'stage', message: `Tasks → quadro: ${ids.join(', ')}`, payload: { request: request.id, tasks: ids, duplicates: judged.duplicates } },
          ]);
          log(`${request.id}: virou ${ids.join(', ')}`);
          return { kind: 'refined', tasks: ids };
        }
        if (!judged.problems.length) {
          const reason = `tudo o que o pedido pede ja esta no quadro: ${judged.duplicates.map((d) => d.id).join(', ')}`;
          await team.fail(request.id, reason);
          return { kind: 'failed', reason };
        }
        feedback = judged.problems.join('\n');
        continue;
      }

      feedback = '';
      lastQuestions = turn.questions;
      for (const q of turn.questions) await say('tasks', 'question', q);
      await techHub.send({ externalId: `${request.id}:conversa`, title: `${request.id} · ${request.title}` }, [
        { type: 'stage', message: `Tasks → Tech-lead: ${turn.questions.length} pergunta(s) sobre ${request.id}` },
      ]);

      const lead = await talk('tech-lead', 'responder', {
        model: config.models.fable,
        system: TECH_LEAD_CLARIFY_PROMPT,
        prompt: leadPrompt({ request, messages, questions: turn.questions, docs }),
        schema: LEAD_TURN_SCHEMA,
        parse: (raw) => LeadTurn.parse(raw),
        round,
      });
      for (const a of lead.answers.filter((x) => x.answer)) await say('tech-lead', 'answer', `${a.question}\n→ ${a.answer}`);
      const unanswered = lead.answers.filter((x) => !x.answer).map((x) => x.question);
      const ownerQuestion = lead.owner_question || (unanswered.length ? unanswered.join('\n') : '');
      if (ownerQuestion) {
        await team.ask(request.id, ownerQuestion);
        log(`${request.id}: pergunta para o Caique: ${ownerQuestion}`);
        return { kind: 'asked', question: ownerQuestion };
      }
    }

    const open = lastQuestions.length ? `\nO que ficou em aberto: ${lastQuestions.join(' / ')}` : feedback ? `\nO que faltou: ${feedback}` : '';
    const question = `A equipe nao fechou as tarefas em ${config.refineRounds} rodadas. O que voce quer exatamente?${open}`;
    await team.ask(request.id, question);
    return { kind: 'asked', question };
  } catch (err) {
    if (err instanceof RequestClosed) return { kind: 'closed', reason: err.message };
    if (err instanceof Halt) {
      if (err.outcome.kind === 'failed') await team.fail(request.id, err.outcome.reason).catch(() => {});
      // The day's cap: the claim goes stale and the request is taken again tomorrow.
      if (err.outcome.kind === 'paused') await say('system', 'note', `Pausado: ${err.outcome.reason}`).catch(() => {});
      return err.outcome;
    }
    throw err;
  }
}
