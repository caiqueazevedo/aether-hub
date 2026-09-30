# Agent Team

Equipe autônoma de agentes que leva tarefas de um backlog até uma branch
entregue (e, com `--push`, um PR rascunho) num repositório. Fase 1 do
[plano-mestre](../ai-workspace/content/projetos/agent-hub/geral/equipe-autonoma/index.md):
MVP assistido, rodado sob comando, com o Caique olhando.

O painel é o [Agent Hub](../agent-hub): o orquestrador aparece lá como o agente
`team`, e **Pausar** e **Desligar** funcionam de verdade.

## Princípio

**O fluxo é código; os modelos entram só onde há julgamento.** Uma máquina de
estados (`src/tasks/state-machine.ts`) move a tarefa. Cada fase persiste a
transição antes de agir, então uma queda ou uma pausa retoma de onde parou.

```
backlog → preparing → context → [planning] → implementing → verifying → reviewing → deciding → delivering → done
                                                   ▲             │                      │
                                                   └── fixing ◄──┴──────────────────────┘      (qualquer fase) → blocked
```

| Fase | Quem | O que acontece |
|---|---|---|
| preparing | código | worktree `<repo>/.worktrees/<id>` na branch `agent/<id>-<slug>`, `setup` do projeto |
| context | Graph | `graphify update` (só AST, sem LLM) + `query --budget` + `affected` dos símbolos citados no brief |
| planning | Opus (complexidade 3–4) / Fable (5) | plano estruturado; o código reprova plano sem critérios de aceite. Tarefas 1–2 pulam esta fase |
| implementing | Opus (3–5) / Sonnet (1–2) + subagente `explorer` (Sonnet) | código + testes + commit na worktree |
| verifying | código | comandos do `.claude/quality.json` do repo; falha é reexecutada uma vez (instável) |
| reviewing | Opus, contexto limpo | achados estruturados com severidade 1–5 |
| deciding | código → Fable | vermelho ou achado ≥ 4 → correção; só achados 3 → supervisor Fable decide; senão entrega |
| fixing | o mesmo dev, sessão retomada | recebe a falha e os achados; o código conta as rodadas e bloqueia se uma rodada não melhorar nada |
| delivering | código | commit do que sobrou, branch; com `--push`, push + `gh pr create --draft`. **Nunca merge** |

## Uso

```bash
pnpm install
pnpm run team doctor            # confere chave, hub, graphify, gh, repos
pnpm run team hub-connect       # registra o agente "team" no hub (uma vez)
pnpm run team task add --project agent-hub --title "..." --brief-file brief.md --complexity 2
pnpm run team status            # tarefas, fase, gasto e voltas
pnpm run team run               # pega a próxima tarefa e leva até o fim
pnpm run team run --task T-001  # uma tarefa específica
pnpm run team run --push        # entrega com push da branch e PR rascunho
```

> É `pnpm run team`, não `pnpm team`: `team` é um comando nativo do npm.

A chave de API da equipe fica em `AGENT_TEAM_ANTHROPIC_API_KEY`. O Agent SDK
exige chave de API; ele não usa o login do claude.ai. O custo sai dessa chave,
fora da assinatura.

## Backlog

Cada tarefa é um markdown em `tasks/`: um frontmatter que o orquestrador lê e
atualiza, e um brief que o Caique escreve. Um bom brief diz o que fazer e
**como saber que ficou pronto**; isso vira o critério de aceite.

- Nomes de símbolos entre crases (`` `AgentView` ``) viram consultas de impacto
  no grafo.
- `complexity` roteia o modelo: 1–2 Sonnet sem planner; 3–4 Opus planeja e
  implementa; 5 Fable planeja.
- Tarefa bloqueada: corrigir a causa e voltar o `status` para `backlog`. Ela
  recomeça na mesma worktree, com o contador de rodadas zerado.
- `tasks/lessons.md` vai para o dev em toda tarefa.

## Segurança

- **Isolamento:** worktree por tarefa. A equipe nunca toca a branch base, nunca
  faz merge e só faz push com `--push`.
- **Uma decisão só por chamada de ferramenta** (`judgeTool` em
  `src/agents/permissions.ts`). Nenhuma ferramenta é pré-aprovada; tudo que o
  modo padrão do SDK não libera sozinho passa por ela, com o papel de quem pede:
  - planner e reviewer só leem;
  - o supervisor não usa ferramenta;
  - só o dev edita, usa Bash e aciona o subagente `explorer`;
  - PowerShell (que no Windows contornaria a política de Bash), web e
    ferramentas desconhecidas são negadas;
  - a exceção é a ferramenta de resposta estruturada do SDK.
- **Tudo dentro da worktree:**
  - Read, Edit, Write, Grep e Glob têm o caminho checado;
  - no Bash, caminho absoluto, `~`, `../` e expansão de variável (`$VAR`,
    `%VAR%`) são recusados.
  - Um `cat` permitido não lê o histórico do PowerShell, o `~/.ssh` nem o
    token do hub.
- **Bash:**
  - a denylist vale sobre o comando inteiro;
  - cada trecho de `&&`, `|` e `;` precisa estar na allowlist;
  - substituição de comando e redirecionamento para arquivo são recusados.
  - Listas em `team.config.ts`.
- **Segredos:** `.env*` bloqueado. O ambiente dos agentes recebe só o básico do
  sistema e a chave, nenhuma outra variável do host.
- **Configuração carregada:** só `settingSources: ['project']`. Os hooks e o
  `CLAUDE.md` do repo alvo valem; os hooks globais do usuário (auto-sync do
  workspace com push) não disparam por agente.
- **Orçamento:** teto por tarefa e por dia (`team.config.ts`). Cada agente
  recebe no máximo o que sobra (`maxBudgetUsd`). Numa sessão retomada, conta só
  o gasto novo, porque o SDK reporta o custo acumulado da sessão.
- **Hub:**
  - `off` aborta o agente em até 15 s e marca a tarefa como bloqueada;
  - `paused` para entre fases;
  - hub fora do ar não para nada, porque o controle falha aberto.

## Desenvolvimento

```bash
pnpm test        # vitest: regras, infra, e run-task de ponta a ponta com runner falso e git real
pnpm typecheck
pnpm lint
```

O SDK fica atrás de `AgentRunner` (`src/agents/runner.ts`). Os testes de
`run-task` usam um runner roteirizado que edita e commita de verdade numa
worktree temporária, sem gastar API.
