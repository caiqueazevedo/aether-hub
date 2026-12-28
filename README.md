# Aether Hub

Monorepo do Aether Hub (antigo Agent Hub): painel, chat, quadro e equipe de agentes do Caique.

| Pasta | Veio de | O que é |
|---|---|---|
| `apps/hub` | caiqueazevedo/agent-hub (develop `590bc65`) | Painel, chat, quadro, MCP e ouvintes. Cloudflare Worker + D1 + React |
| `packages/agent-team` | caiqueazevedo/agent-team (develop `6ce31b7`) | Equipe autônoma de agentes (segmento aetherius do hub) |
| `packages/auditor` | caiqueazevedo/auditor (develop `8119b2b`) | Auditoria de sites que alimenta a página Auditoria |

Cada pasta continua com o próprio `package.json`, lockfile e comandos: rode-os de dentro dela
(`cd apps/hub && pnpm install && pnpm test`). O README de cada pasta explica o resto.

## Estado da mudança

- A produção ainda sai do repo **agent-hub** (branch master, endereço agent-hub.caiqueazevedu.workers.dev).
  A troca do build e do endereço é a tarefa `#infra` do backlog.
- Os repos antigos continuam como estavam, sem arquivar.
- Nomes, textos, MCP e endereços ainda dizem "Agent Hub". As tarefas da renomeação estão no backlog do hub.

## Histórico

O histórico completo de cada repo veio junto, num merge por pasta. Para ver o log de um arquivo
de antes da unificação, use o lado de origem do merge, por exemplo:

```sh
git log 01337c8^2 -- src/worker/mcp.ts        # apps/hub
```

## Identificadores

Toda tarefa do Aether Hub leva um identificador da área. A lista fica em
[docs/identificadores.md](docs/identificadores.md).
