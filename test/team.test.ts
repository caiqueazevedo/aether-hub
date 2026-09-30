import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compilePolicy, judgeTool, PROFILES } from '../src/agents/permissions.ts';
import { teamAgents } from '../src/agents/roles.ts';
import { globToRegExp, matchesAny, ownerOf, routeFailure, writableFor, type AreaMap } from '../src/pipeline/areas.ts';
import { featureFolders, renderTaskDoc, writeTaskDoc, type DocRecord } from '../src/pipeline/document.ts';
import { planText, validatePlan } from '../src/pipeline/planner.ts';
import { alreadyRefined, judgeRefinement, writeChildren } from '../src/pipeline/refine.ts';
import { listTasks, TaskMeta, writeTask } from '../src/tasks/task-file.ts';
import { TeamConfig } from '../src/config.ts';
import rawConfig from '../team.config.ts';

// Through the schema, as loadConfig does: defaults (docs, shared…) only exist after parsing.
const config = TeamConfig.parse(rawConfig);

const hub = config.projects['agent-hub'];
const map: AreaMap = { areas: hub.areas, shared: hub.shared };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('globs and ownership', () => {
  it('matches ** at any depth, * within a segment, and nothing else', () => {
    expect(globToRegExp('src/web/**').test('src/web/views/AgentView.tsx')).toBe(true);
    expect(globToRegExp('src/web/**').test('src/worker/db.ts')).toBe(false);
    expect(globToRegExp('**/*.md').test('README.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/a/b.md')).toBe(true);
    expect(globToRegExp('*.md').test('docs/b.md')).toBe(false);
    expect(globToRegExp('tsconfig*.json').test('tsconfig.worker.json')).toBe(true);
    expect(globToRegExp('index.html').test('index_html')).toBe(false); // the dot is literal
  });

  it('knows which specialist owns a file', () => {
    expect(ownerOf('src/web/views/AgentView.tsx', map)).toBe('front-end');
    expect(ownerOf('migrations/0004_segments.sql', map)).toBe('back-end');
    expect(ownerOf('wrangler.jsonc', map)).toBe('cloud');
    expect(ownerOf('README.md', map)).toBeNull();
  });

  it('lets a specialist write its area and the shared files only', () => {
    const front = writableFor('front-end', map);
    expect(matchesAny('src/web/App.tsx', front)).toBe(true);
    expect(matchesAny('package.json', front)).toBe(true);
    expect(matchesAny('src/worker/db.ts', front)).toBe(false);
  });

  it('sends a failing check to the owners of the files it mentions, else to the last area that worked', () => {
    const out = 'FAIL src/web/views/views.test.tsx > AgentView\n  at src\\web\\lib\\api.ts:12:3';
    expect(routeFailure(out, map, ['back-end', 'front-end'])).toEqual(['front-end']);
    expect(routeFailure('FAIL test/worker/api.test.ts and src/web/App.tsx', map, ['back-end', 'front-end'])).toEqual(['back-end', 'front-end']);
    expect(routeFailure('Error: out of memory', map, ['back-end', 'front-end'])).toEqual(['front-end']);
    // A file owned by an area that did not work on the task does not pull it in.
    expect(routeFailure('FAIL src/web/App.tsx', map, ['back-end'])).toEqual(['back-end']);
  });
});

describe('profiles', () => {
  const policy = compilePolicy(config.bash.allow, config.bash.deny);
  const root = 'G:/agent-hub/.worktrees/T-002';
  const judge = (profile: ReturnType<typeof PROFILES.readOnly>, tool: string, input: Record<string, unknown>) => judgeTool({ profile, root, tool, input }, policy);

  it('refuses a specialist edit outside its area, and tells it what to do', () => {
    const front = PROFILES.specialist('front-end', writableFor('front-end', map));
    expect(judge(front, 'Edit', { file_path: `${root}/src/web/App.tsx` })).toEqual({ allow: true });
    expect(judge(front, 'Write', { file_path: 'package.json' })).toEqual({ allow: true });
    const refused = judge(front, 'Edit', { file_path: `${root}/src/worker/db.ts` });
    expect(refused).toMatchObject({ allow: false, reason: expect.stringContaining('fora da area front-end: src/worker/db.ts') });
    expect(judge(front, 'Read', { file_path: `${root}/src/worker/db.ts` })).toEqual({ allow: true }); // reading is free
  });

  it('keeps reviewers, the Tech-lead and Tasks read-only', () => {
    const review = PROFILES.readOnly('back-end (revisao)');
    expect(judge(review, 'Read', { file_path: 'src/worker/db.ts' })).toEqual({ allow: true });
    expect(judge(review, 'Edit', { file_path: 'src/worker/db.ts' })).toMatchObject({ allow: false });
    expect(judge(review, 'Bash', { command: 'git status' })).toMatchObject({ allow: false });
  });

  it('lets Documentation edit docs, and nothing else', () => {
    const docs = PROFILES.documentation(hub.docs);
    expect(judge(docs, 'Edit', { file_path: 'README.md' })).toEqual({ allow: true });
    expect(judge(docs, 'Write', { file_path: 'docs/segments.md' })).toEqual({ allow: true });
    expect(judge(docs, 'Edit', { file_path: 'src/web/App.tsx' })).toMatchObject({ allow: false });
    expect(judge(docs, 'Bash', { command: 'git add -A && git commit -m "docs: segments"' })).toEqual({ allow: true });
  });
});

describe('the six agents', () => {
  it('keeps the phase-1 slug for the Tech-lead and makes the sub-agents watch-only', () => {
    const agents = teamAgents('team');
    expect(Object.values(agents).map((a) => a.slug)).toEqual(['team', 'team-front-end', 'team-back-end', 'team-cloud', 'team-tasks', 'team-docs']);
    expect(agents.tasks.controllable).toBe(false);
    expect(agents.documentation.controllable).toBe(false);
    expect(agents['front-end'].controllable).toBe(true);
  });
});

describe('Tasks sub-agent verdicts', () => {
  const base = { complexity: null, criteria: [], areas: [] } as Pick<TaskMeta, 'complexity' | 'criteria' | 'areas'>;
  const answer = { ready: true, question: '', acceptance_criteria: ['teste cobre X'], areas: ['front-end'], complexity: 2, split: [] };

  it('asks when the demand is vague', () => {
    expect(judgeRefinement({ ...answer, ready: false, question: 'Qual tela?' }, base)).toEqual({ kind: 'ask', question: 'Qual tela?' });
  });

  it('keeps what the Caique set over what the sub-agent suggests', () => {
    const verdict = judgeRefinement({ ...answer, complexity: 4 }, { complexity: 2, criteria: ['o meu criterio'], areas: [] });
    expect(verdict).toEqual({ kind: 'go', areas: ['front-end'], criteria: ['o meu criterio'], complexity: 2 });
  });

  it('asks when no area was identified, instead of guessing a specialist', () => {
    expect(judgeRefinement({ ...answer, areas: [] }, base)).toMatchObject({ kind: 'ask' });
  });

  it('splits only with two or more pieces, writing children after the last id', () => {
    writeTask({ path: join(dir, 'T-007-x.md'), meta: TaskMeta.parse({ id: 'T-007', title: 'Demanda grande', project: 'agent-hub', priority: 2 }), brief: 'x' });
    const parent = listTasks(dir)[0];
    const item = (title: string) => ({ title, brief: `faça ${title}`, areas: ['back-end'] as const, complexity: 2, acceptance_criteria: [`${title} testado`] });
    expect(judgeRefinement({ ...answer, split: [item('Item único')] }, base).kind).toBe('go');

    const verdict = judgeRefinement({ ...answer, split: [item('Endpoint novo'), item('Tela nova')] }, base);
    expect(verdict.kind).toBe('split');
    const children = writeChildren(parent, verdict.kind === 'split' ? verdict.items : [], dir);
    expect(children.map((c) => c.meta.id)).toEqual(['T-008', 'T-009']);
    expect(children[0].meta).toMatchObject({ parent: 'T-007', priority: 2, areas: ['back-end'], complexity: 2, criteria: ['Endpoint novo testado'] });
    expect(alreadyRefined(children[0].meta)).toBe(true); // children skip a second refinement
  });
});

describe('Tech-lead plans', () => {
  const plan = {
    summary: 's',
    steps: [
      { area: 'back-end', description: 'rota /api/x' },
      { area: 'front-end', description: 'tela que consome /api/x' },
    ],
    order: ['back-end'],
    contracts: 'GET /api/x → { total: number }',
    acceptance_criteria: ['teste de rota', 'teste de tela'],
    risks: [],
  };

  it('never loses an area that has steps but no turn in the order', () => {
    expect(validatePlan(plan).order).toEqual(['back-end', 'front-end']);
    expect(() => validatePlan({ ...plan, acceptance_criteria: [] })).toThrow('criterios');
  });

  it('shows each specialist its own steps and the contracts', () => {
    const text = planText(validatePlan(plan), 'front-end');
    expect(text).toContain('Your steps (front-end):\n1. tela que consome /api/x');
    expect(text).toContain('[back-end] rota /api/x');
    expect(text).toContain('GET /api/x → { total: number }');
  });
});

describe('task doc', () => {
  const doc: DocRecord = {
    slug: 'show-today-cost',
    funcionalidade: 'hub',
    type: 'feature',
    problem: 'O cabeçalho não mostrava o custo.',
    solution: 'Mostrar o custo do dia.',
    technical: 'AgentView + teste.',
    pr_body: 'corpo',
  };
  const facts = {
    taskId: 'T-002',
    title: 'Mostrar custo',
    project: 'agent-hub',
    stack: 'node-ts',
    commits: ['abc1234', 'def5678'],
    pr: null,
    costUsd: 0.4321,
    iterations: 1,
    history: [
      { from: 'backlog' as const, to: 'preparing' as const, reason: 'tarefa escolhida', at: Date.parse('2026-09-30T08:00:00Z') },
      { from: 'preparing' as const, to: 'refining' as const, reason: 'worktree pronta', at: Date.parse('2026-09-30T08:01:00Z') },
    ],
    now: Date.parse('2026-09-30T08:10:00Z'),
  };

  it('takes the facts from the orchestrator and the prose from the sub-agent', () => {
    const text = renderTaskDoc(doc, facts);
    const front = parse(text.split('---')[1]);
    expect(front).toMatchObject({ title: 'Mostrar custo', type: 'feature', status: 'done', start_date: '2026-09-30', project: 'agent-hub', funcionalidade: 'hub', stack: 'node-ts', coverage: null });
    expect(front.refs).toEqual({ task: 'T-002', commits: ['abc1234', 'def5678'], pr: null });
    expect(text).toContain('## Problema\n\nO cabeçalho não mostrava o custo.');
    expect(text).toContain('- **2026-09-30 05:00** — backlog → preparing: tarefa escolhida'); // São Paulo time
    expect(text).toContain('US$ 0.43');
  });

  it('creates the feature folder index like /plan does, and never overwrites a task doc', () => {
    const first = writeTaskDoc(dir, doc, 'um');
    expect(first).toBe(join(dir, 'hub', 'show-today-cost', 'index.md'));
    expect(readFileSync(join(dir, 'hub', 'index.md'), 'utf8')).toContain('_Tasks aparecem como sub-páginas._');
    const second = writeTaskDoc(dir, doc, 'dois');
    expect(second).toBe(join(dir, 'hub', 'show-today-cost-2', 'index.md'));
    expect(readFileSync(first, 'utf8')).toBe('um');
  });

  it('offers the existing feature folders, with geral always available', () => {
    mkdirSync(join(dir, 'equipe'));
    writeFileSync(join(dir, 'index.md'), 'x');
    expect(featureFolders(dir)).toEqual(['geral', 'equipe']);
    expect(featureFolders(join(dir, 'nao-existe'))).toEqual(['geral']);
    expect(existsSync(join(dir, 'geral'))).toBe(false);
  });
});
