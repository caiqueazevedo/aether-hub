---
id: T-001
title: Mostrar custo de hoje no cabeçalho do agente
project: agent-hub
complexity: 2
priority: 1
status: done
branch: agent/T-001-mostrar-custo-de-hoje-no-cabecalho-do-ag
pr: null
cost_usd: 0.3143
blocked_reason: null
---

Na página de um agente (`AgentView`), o cabeçalho mostra nome, status e
último sinal, mas não o custo. O dado já chega no resumo do agente
(`AgentSummary.today.costUsd`) e já é exibido nos cards da frota.

O que fazer:
- Mostrar, ao lado do "último sinal", o custo de hoje no formato já usado na
  frota (`formatCost`), e o número de execuções de hoje.
- Seguir o visual existente: texto `meta` (JetBrains Mono), sem cor nova.

Pronto quando:
- O cabeçalho do agente mostra "US$ X,XX hoje · N execuções".
- Um teste de componente cobre o texto com custo zero e com custo maior que zero.
- `pnpm typecheck` e `pnpm test` passam.
