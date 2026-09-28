# Agent Hub

Painel para listar, controlar e acompanhar em tempo real os agentes Claude do
Caique. Os agentes de runtime (Willow e os próximos) podem ser iniciados,
pausados e desligados. Os subagentes do Claude Code aparecem somente para
leitura.

| | |
|---|---|
| Stack | Cloudflare Worker (Hono) · D1 · Durable Object · React 19 · Vite 7 · Tailwind v4 |
| Visual | identidade Aetherion (vidro sobre preto, um acento, Nunito + JetBrains Mono) |
| Dev | `pnpm dev` → http://localhost:5178 |

## Como funciona

```
agente ──POST /ingest/events (Bearer)──► Worker ──► D1 (agents, runs, events)
                                           │
                                           └─► FleetRoom DO ──WebSocket──► painel
agente ◄──── resposta do ingest / GET /ingest/control: { desiredState, cancel }
```

- **D1 é a fonte de verdade.** O DO só repassa o que já foi gravado, então um
  painel que reconecta relê o D1 e não perde nada.
- **Status é derivado, nunca gravado** (`src/worker/status.ts`). Os estados
  possíveis são:
  - `offline`: o agente foi desligado, está sem heartbeat ou é um subagente
    parado;
  - `trabalhando`: tem um run aberto;
  - `online`: qualquer outro caso.
  - "Pausado" aparece como selo por cima do status.
- **Controle é por pull.** O agente lê o controle na resposta de cada ingest ou
  no `GET /ingest/control`:
  - `paused`: o agente termina o passo atual e não pega o próximo;
  - `off`: o hub marca o run aberto com `cancel`, e o agente encerra com
    `status: 'cancelled'`.
- **Manutenção:** um cron de 15 min marca como `failed` todo run sem sinal há
  30 min e apaga o `payload` dos eventos com mais de 90 dias. A linha do evento
  continua lá.
- **Dias** são cortados em America/Sao_Paulo (UTC−3 fixo).

## Contrato de ingest (para quem implementa um agente)

```http
POST /ingest/events
Authorization: Bearer ah_…
Content-Type: application/json

{
  "run": {
    "externalId": "willow-job-uuid",      // obrigatório: um run por externalId
    "title": "Importar: Community Day",   // opcional
    "status": "running|done|failed|cancelled",
    "summary": "2 rascunhos criados",
    "reopen": false,                      // true só para reabrir um run encerrado (ex.: retomar job que falhou)
    "addUsage": { "inputTokens": 1200, "outputTokens": 300, "costUsd": 0.013 }  // somado
  },
  "events": [
    { "type": "stage|tool_call|tool_result|model_call|message|log|error|state",
      "level": "debug|info|warn|error", "message": "Extraindo", "payload": { }, "ts": 1790620000000 }
  ]
}
→ 202 { "runId": "…", "control": { "desiredState": "online|paused|off", "cancel": false } }
```

- **Status é monotônico.** Depois de `done`, `failed` ou `cancelled`, o run não
  volta a `running` nem troca de status final, mesmo que chegue um lote atrasado
  ou repetido. Os eventos desse lote são gravados normalmente. Para retomar de
  propósito, mande `reopen: true`.
- Cada lote é uma transação só no D1. Com 100 eventos são cerca de 10 consultas,
  dentro do teto de 50 por invocação do plano Free.
- O `payload` acima de 16 KB é truncado e fica com uma prévia.
- Um `ts` no futuro é trazido para "agora".
- O agente **nunca deve falhar** porque o hub caiu: reportar é best-effort, com
  timeout curto. Na dúvida, siga como `online`.

## Registrar um agente

Com o Access na frente (produção), pelo navegador ou com `cloudflared access curl`:

```bash
curl -X POST https://<hub>/api/agents -H 'Content-Type: application/json' \
  -d '{"slug":"willow","name":"Professor Willow","kind":"runtime","project":"questlog"}'
```

O token volta **uma única vez** e o hub guarda só o hash SHA-256. Ele vai como
secret no lado do agente (ex.: `AGENT_HUB_TOKEN` no Supabase). `kind:
"claude-code"` cria um agente só-leitura.

## Desenvolvimento

```bash
pnpm install
pnpm db:migrate:local      # cria o D1 local
pnpm dev                   # Worker + SPA em :5178 (Access desligado via .dev.vars)
pnpm seed:fake             # dois agentes simulados emitindo runs sem parar
pnpm test                  # Worker (vitest-pool-workers) + UI (jsdom)
pnpm typecheck
```

`.dev.vars` precisa de `ENVIRONMENT=dev`, que é o único jeito de pular o Access.
Em qualquer outro valor, sem `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` a API responde
500 (fail closed).

## Deploy (primeira vez)

1. `wrangler d1 create agent-hub` e colar o `database_id` no `wrangler.jsonc`.
2. `pnpm db:migrate:remote`.
3. Criar uma aplicação **Cloudflare Access** (self-hosted) para o domínio do
   hub, com política só para o e-mail do Caique e o bypass **só** em
   `/ingest/*`, que usa token próprio.
4. Preencher `ACCESS_TEAM_DOMAIN` (ex.: `caique.cloudflareaccess.com`) e
   `ACCESS_AUD` (o "Application Audience Tag") em `vars`.
5. `pnpm run deploy`.
