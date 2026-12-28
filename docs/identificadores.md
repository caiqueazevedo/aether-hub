# Identificadores do Aether Hub

Toda tarefa vinculada ao Aether Hub leva um identificador da área que ela muda.
Funcionalidade nova que não cabe em nenhuma área ganha um identificador novo nesta tabela,
no mesmo PR que a cria.

Formato da tarefa:

```
Nome da tarefa: <título>
Vinculada a: Aether Hub
Identificador: #<área>
```

| Identificador | Área | Onde fica |
|---|---|---|
| `#cockpit` | Cockpit e Execução | `apps/hub`: `/`, `/execucao`, `scripts/cockpit-sync.mjs` |
| `#segmentos` | Segmentos (frota) | `apps/hub`: `/segmentos`, `/s/:segment` |
| `#agentes` | Agentes: perfil, controle (pausar, desligar), ingest de eventos | `apps/hub`: `/agents/:slug`, `/ingest/events` |
| `#backlog` | Backlog de pedidos | `apps/hub`: `/backlog` |
| `#quadro` | Quadro de tarefas | `apps/hub`: `/board`, ferramentas `board_*` |
| `#chat` | Chat: salas, cards, decisões, issues, planos, mídia | `apps/hub`: `/chat` |
| `#listener` | Ouvinte do chat e agentes no PC | `apps/hub`: `scripts/chat-listener*.mjs`, `docs/agents/` |
| `#mcp` | Servidor MCP do hub | `apps/hub`: `src/worker/mcp.ts`, `/ingest/mcp` |
| `#conexoes` | Conexões e tokens de agentes | `apps/hub`: `/conexoes`, `scripts/connect-claude-code.mjs` |
| `#auditoria` | Auditoria de sites | `apps/hub`: `/auditoria`, `scripts/audit-runner*.mjs`; `packages/auditor` |
| `#adsense` | Avaliação AdSense da auditoria | `packages/auditor/src/adsense`, seção AdSense da Auditoria |
| `#vendas` | Vendas (conversas do bot site-sales) | `apps/hub`: `/vendas` |
| `#equipe` | Equipe autônoma | `packages/agent-team` |
| `#infra` | Worker, D1, R2, deploy, Cloudflare Access, CI | `apps/hub/wrangler.jsonc`, `migrations/` |
| `#marca` | Nome, identidade visual, textos e documentação | todo o repo |
