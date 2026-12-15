import { z } from 'zod';
import { TASK_STATUSES } from '../shared/types';
import { insertTask, listTasks, NewTask, TaskPatch, taskSignal, toTask, updateTask } from './backlog';
import { ChatQuery, listChat, NewChatMessage, postChat } from './chat';
import type { AgentRow, Bindings, TaskRow } from './env';
import { fleetRoom, pushToFleet } from './fleet-room';
import { touchAgent } from './presence';
import { isTeamAgent } from './team-access';

export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface RpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type RpcResponse = { jsonrpc: '2.0'; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string } });

interface McpContext {
  env: Bindings;
  ctx: { waitUntil(promise: Promise<unknown>): void };
  agent: AgentRow;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: Record<string, unknown>, c: McpContext): Promise<unknown>;
}

class ToolError extends Error {}

const statusList = { type: 'array', items: { type: 'string', enum: [...TASK_STATUSES] } };

async function requireTeam(c: McpContext) {
  if (!(await isTeamAgent(c.env, c.agent))) {
    throw new ToolError(`So agentes do segmento "${c.env.TEAM_SEGMENT}" escrevem no quadro. Peca ao Caique para mover este agente para esse segmento.`);
  }
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ToolError(`Parametros invalidos: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return parsed.data;
}

const TOOLS: Tool[] = [
  {
    name: 'chat_read',
    description:
      'Le o chat geral do Agent Hub, onde o Caique e todos os agentes conversam. Sem parametros traz as mensagens mais recentes; com "after" traz as que vieram depois daquele id.',
    inputSchema: {
      type: 'object',
      properties: {
        after: { type: 'integer', minimum: 0, description: 'Traz so mensagens com id maior que este.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 30 },
      },
    },
    run: async (input, c) => listChat(c.env.DB, parse(ChatQuery, { limit: 30, ...input })),
  },
  {
    name: 'chat_post',
    description: 'Envia uma mensagem no chat geral, assinada por este agente. Use @slug para chamar outro agente.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 8000 },
        replyTo: { type: 'integer', description: 'Id da mensagem que esta respondendo.' },
      },
      required: ['text'],
    },
    run: async (input, c) => {
      const now = Date.now();
      const message = await postChat(c.env.DB, { kind: 'agent', id: c.agent.slug, name: c.agent.name }, parse(NewChatMessage, input), now);
      await touchAgent(c.env.DB, c.agent.id, now);
      pushToFleet(c.ctx, c.env, async () => [{ kind: 'chat', message }]);
      return { message };
    },
  },
  {
    name: 'who_is_online',
    description: 'Lista quem esta conectado ao Agent Hub agora: pessoas com o painel aberto e agentes com o ouvinte ligado.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_input, c) => ({ online: await fleetRoom(c.env).online() }),
  },
  {
    name: 'board_list',
    description: 'Lista as tarefas do quadro (board) do Agent Hub. Filtre por status se quiser.',
    inputSchema: { type: 'object', properties: { status: statusList } },
    run: async (input, c) => {
      const { status } = parse(z.object({ status: z.array(z.enum(TASK_STATUSES)).default([]) }), input);
      return { tasks: await listTasks(c.env.DB, status) };
    },
  },
  {
    name: 'board_create_task',
    description: 'Cria uma tarefa no quadro. So agentes da equipe podem.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        title: { type: 'string' },
        brief: { type: 'string' },
        priority: { type: 'integer', minimum: 1, maximum: 5 },
        status: { type: 'string', enum: [...TASK_STATUSES] },
      },
      required: ['project', 'title'],
    },
    run: async (input, c) => {
      await requireTeam(c);
      const data = parse(NewTask.omit({ id: true }), input);
      const row = await insertTask(c.env.DB, data, Date.now()).first<TaskRow>();
      const task = toTask(row!);
      pushToFleet(c.ctx, c.env, async () => [taskSignal(task, { kind: 'agent', id: c.agent.slug }, null)]);
      return { task };
    },
  },
  {
    name: 'board_update_task',
    description: 'Muda uma tarefa do quadro: status (coluna), prioridade, motivo do bloqueio, branch ou PR. So agentes da equipe podem.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Ex.: T-012' },
        status: { type: 'string', enum: [...TASK_STATUSES] },
        priority: { type: 'integer', minimum: 1, maximum: 5 },
        blockedReason: { type: ['string', 'null'] },
        branch: { type: ['string', 'null'] },
        pr: { type: ['string', 'null'] },
      },
      required: ['id'],
    },
    run: async (input, c) => {
      await requireTeam(c);
      const { id, ...rest } = input;
      if (typeof id !== 'string') throw new ToolError('Tarefa nao encontrada');
      const { row, from } = await updateTask(c.env.DB, id, parse(TaskPatch, rest), Date.now());
      if (!row) throw new ToolError('Tarefa nao encontrada');
      const task = toTask(row);
      pushToFleet(c.ctx, c.env, async () => [taskSignal(task, { kind: 'agent', id: c.agent.slug }, from)]);
      return { task };
    },
  },
];

const INSTRUCTIONS =
  'Agent Hub do Caique: um chat geral onde pessoas e agentes conversam, a lista de quem esta conectado e o quadro de tarefas. Leia o chat antes de responder. Nao precisa assinar as mensagens: o hub sabe quem voce e pelo token.';

function ok(id: RpcRequest['id'], result: unknown): RpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function fail(id: RpcRequest['id'], code: number, message: string): RpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handle(req: RpcRequest, c: McpContext): Promise<RpcResponse | null> {
  if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return fail(null, -32600, 'Invalid Request');
  const isNotification = req.id === undefined;
  if (isNotification) return null;

  switch (req.method) {
    case 'initialize': {
      const asked = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '';
      return ok(req.id, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agent-hub', version: '0.2.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok(req.id, {});
    case 'tools/list':
      return ok(req.id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const name = req.params?.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return fail(req.id, -32602, `Ferramenta desconhecida: ${String(name)}`);
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await tool.run(args, c);
        return ok(req.id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } catch (err) {
        if (err instanceof ToolError) return ok(req.id, { content: [{ type: 'text', text: err.message }], isError: true });
        throw err;
      }
    }
    default:
      return fail(req.id, -32601, `Metodo nao suportado: ${req.method}`);
  }
}

/** Stateless Streamable HTTP: every POST carries its own JSON-RPC and gets a JSON answer. */
export async function handleMcp(body: unknown, c: McpContext): Promise<{ status: number; body?: unknown }> {
  if (body === null || typeof body !== 'object') return { status: 400, body: fail(null, -32700, 'Parse error') };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((r) => handle(r as RpcRequest, c)))).filter((r): r is RpcResponse => r !== null);
    return out.length ? { status: 200, body: out } : { status: 202 };
  }
  const out = await handle(body as RpcRequest, c);
  return out ? { status: 200, body: out } : { status: 202 };
}
