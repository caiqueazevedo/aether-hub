import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { query, type AgentDefinition, type CanUseTool, type EffortLevel } from '@anthropic-ai/claude-agent-sdk';
import type { StreamMessage } from './stream-to-events.ts';

import type { Area } from '../pipeline/areas.ts';

/** The Aetherius team: the Tech-lead, one specialist per area, and two sub-agents. */
export type Role = 'tech-lead' | Area | 'tasks' | 'documentation';

export interface AgentRequest {
  role: Role;
  /** What this run is for (implement, review, plan, decide…): shown in the hub and used by tests. */
  purpose: string;
  model: string;
  effort: EffortLevel;
  /** Role instructions, appended to the Claude Code preset so its tools keep their own guidance. */
  systemAppend: string;
  prompt: string;
  cwd: string;
  allowedTools: string[];
  disallowedTools?: string[];
  agents?: Record<string, AgentDefinition>;
  /** JSON schema for a structured final answer (planner, reviewer, supervisor). */
  outputSchema?: Record<string, unknown>;
  resume?: string;
  maxBudgetUsd: number;
  maxTurns: number;
  signal: AbortSignal;
  canUseTool: CanUseTool;
  onMessage(message: StreamMessage): void;
}

export interface AgentResult {
  sessionId: string;
  subtype: string;
  text: string;
  structured: unknown;
  /** The SDK's cumulative figure for the session — on a resume it includes earlier runs. */
  sessionCostUsd: number;
  turns: number;
  /**
   * The API refused or failed. The SDK reports some of these (no credit, bad
   * key) as `success` with the error text as the result, so `subtype` alone
   * would let a task carry on after an agent that never worked.
   */
  isError: boolean;
  /** `billing_error`, `authentication_failed`, `rate_limit`… when the SDK says which. */
  errorKind: string | null;
}

/** The seam the pipeline depends on; tests replace it with a scripted fake. */
export interface AgentRunner {
  run(request: AgentRequest): Promise<AgentResult>;
}

/**
 * Only these reach the agent process. The orchestrator's environment can hold
 * any key the Caique has exported; the agents get the system basics, the API
 * key and the subagent limits, nothing else.
 */
const ENV_PASSTHROUGH = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'windir', 'WINDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'OS', 'LANG', 'TERM', 'PNPM_HOME', 'NODE_OPTIONS',
];

/**
 * The environment for anything that runs code an agent wrote: the agents
 * themselves, the checks the orchestrator runs on their work, the preview
 * server. The system basics and nothing else from the host — no key, no
 * token — and the Caique's logins out of reach: wrangler and gh read their
 * config from the sandbox and find none, and git gets no credential helper
 * (it commits, it never authenticates).
 */
export function sandboxEnv(sandbox: string, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_PASSTHROUGH) {
    const v = source[k];
    if (v !== undefined) env[k] = v;
  }
  return {
    ...env,
    XDG_CONFIG_HOME: join(sandbox, 'config'),
    GH_CONFIG_DIR: join(sandbox, 'gh'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
  };
}

export function agentEnv(apiKey: string, sandbox: string, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    ...sandboxEnv(sandbox, source),
    ANTHROPIC_API_KEY: apiKey,
    // Subagents may not spawn their own, and at most four run at once.
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4',
  };
}

export class SdkRunner implements AgentRunner {
  /** `sandbox`: an empty directory standing in for the user's config dirs (see agentEnv). */
  constructor(
    private readonly apiKey: string,
    private readonly sandbox: string,
  ) {
    mkdirSync(join(sandbox, 'config'), { recursive: true });
    mkdirSync(join(sandbox, 'gh'), { recursive: true });
  }

  async run(req: AgentRequest): Promise<AgentResult> {
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    req.signal.addEventListener('abort', onAbort, { once: true });

    const q = query({
      prompt: req.prompt,
      options: {
        model: req.model,
        effort: req.effort,
        cwd: req.cwd,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: req.systemAppend },
        // Project settings only: the repo's CLAUDE.md and hook kit apply; the
        // user's global hooks (workspace auto-sync and push) must not fire per agent.
        settingSources: ['project'],
        permissionMode: 'default',
        allowedTools: req.allowedTools,
        disallowedTools: req.disallowedTools,
        canUseTool: req.canUseTool,
        agents: req.agents,
        outputFormat: req.outputSchema ? { type: 'json_schema', schema: req.outputSchema } : undefined,
        resume: req.resume,
        maxBudgetUsd: req.maxBudgetUsd,
        maxTurns: req.maxTurns,
        env: agentEnv(this.apiKey, this.sandbox),
        abortController,
      },
    });

    let result: AgentResult | null = null;
    let errorKind: string | null = null;
    try {
      for await (const message of q) {
        req.onMessage(message as unknown as StreamMessage);
        if (message.type === 'assistant' && message.error) errorKind = message.error;
        if (message.type === 'result') {
          result = {
            sessionId: message.session_id,
            subtype: message.subtype,
            text: message.subtype === 'success' ? message.result : '',
            structured: message.subtype === 'success' ? message.structured_output : undefined,
            sessionCostUsd: message.total_cost_usd,
            turns: message.num_turns,
            isError: message.is_error || errorKind !== null,
            errorKind,
          };
        }
      }
    } catch (err) {
      // The SDK throws after yielding an error result; the result already holds what we need.
      if (!result) throw err;
    } finally {
      req.signal.removeEventListener('abort', onAbort);
    }
    if (!result) throw new Error(`${req.role}: a sessao terminou sem resultado`);
    return result;
  }
}
