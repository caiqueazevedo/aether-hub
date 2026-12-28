# Agent Hub

Painel para listar, controlar e acompanhar em tempo real os agentes Claude do
Caique. Os agentes de runtime (Willow e os próximos) podem ser iniciados,
pausados e desligados. Os subagentes do Claude Code aparecem somente para
leitura.

| | |
|---|---|
| Stack | Cloudflare Worker (Hono) · D1 · Durable Object · React 19 · Vite 7 · Tailwind v4 |
| Visual | tema Nebula sobre a identidade Aetherion (vidro, um acento violeta, hexágonos, Nunito + JetBrains Mono) |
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
      "level": "debug|info|warn|error", "message": "Extraindo", "payload": { }, "ts": 1790620000000,
      "to": "outro-agente" }                // opcional: a mensagem é para esse agente (o grafo mostra a conversa)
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

## Segmentos

A tela inicial mostra **segmentos**, não agentes: cada um agrupa os agentes de
uma área, por exemplo **Pogo** para os de Pokémon GO e **Aetherius** para a
equipe autônoma. Entrar num segmento mostra os agentes dele num **grafo**:
cada agente é um hexágono, a hierarquia desce de cima para baixo e o canvas
arrasta, dá zoom e se enquadra sozinho. Clicar num agente abre o painel com
os números de hoje, as conexões, os serviços e os controles. O filtro de
status só apaga os outros nós; nenhum some.

- **Segmento não é projeto.** O `project` diz de onde o agente vem; o segmento
  diz onde ele aparece, e pode juntar vários projetos.
- **Um segmento por agente, no máximo.** Agente sem segmento aparece no card
  "Sem segmento", que só existe enquanto houver algum.
- **Gestão pela tela:**
  - criar ("Novo segmento") e editar ou apagar ("Editar", na página do
    segmento);
  - mover um agente pelo seletor "Segmento" na página dele.
  - Apagar um segmento nunca apaga agentes: eles voltam para "Sem segmento".
- **Registro já no segmento:** `POST /api/agents` e `POST /api/collectors`
  aceitam `segment` (slug). O subagente do Claude Code que um coletor cria
  pela primeira vez **herda o segmento do coletor**. `PATCH /api/collectors/:slug`
  aponta um coletor existente para outro segmento.
- **Hierarquia:** `parentSlug` diz a quem o agente responde. Muda pelo
  seletor "Superior" na página do agente, ou com `parent` (slug, ou `null`)
  em `POST /api/agents` e `PATCH /api/agents/:slug`. O hub recusa o próprio
  agente, slug que não existe e ciclo. Um superior fora do segmento não
  desenha link, e o agente vira topo ali.
- **Comunicando:** um evento de ingest com `to` (slug de outro agente) é uma
  mensagem para ele. O hub guarda quem falou com quem em `agent_talk`, serve
  em `GET /api/links` e empurra cada mudança pelo WebSocket (`talk`). No
  grafo, um link fica ativo (a onda de energia, de quem falou para quem
  ouviu) enquanto a última mensagem tem menos de 1 min. Quem conversou sem
  hierarquia entre si vira **par** (linha tracejada).
- **Colmeia:** agentes sem superior e sem subordinados ficam numa colmeia de
  hexágonos ao lado das árvores; uma frota sem hierarquia nenhuma vira só a
  colmeia.
- **Claude Code:** o primeiro hook de um coletor cria o agente
  `claude-code-<projeto>` ("Claude Code · projeto"), que representa a sessão
  principal: online por 15 min depois de cada hook. Os subagentes do projeto
  nascem abaixo dele (os antigos sem superior são adotados uma vez), o início
  de cada subagente conta como mensagem da sessão para ele, e o que o
  subagente faz e responde conta como mensagem de volta.
- **Ícone do agente:** `icon` em `POST`/`PATCH /api/agents` ou no seletor
  "Ícone" da página do agente; sem ele, robô (runtime) ou terminal (Claude Code).
- **Visual:** segmentos se distinguem por ícone e nome, não por cor. A tela
  inicial mostra todos ao mesmo tempo, e a identidade admite um acento por
  tela.

## Subagentes do Claude Code

Os subagentes de um projeto entram por **hooks HTTP** do Claude Code, não por
token de agente:

```bash
node scripts/connect-claude-code.mjs --repo G:/aetherion-os/external-apps/questlog --project questlog --segment pogo
```

O script registra um **coletor** para o projeto (`POST /api/collectors`) e
grava os hooks no `.claude/settings.local.json` do repo. Esse arquivo é local e
fica fora do git, então o token não vaza. Rodar o script de novo substitui os
hooks do hub e preserva os outros.

- **Agente por tipo.** O hub cria um agente só-leitura para cada `agent_type`
  que aparecer, com slug `<tipo>-<projeto>`. Cada invocação vira um run com o
  `agent_id` como `externalId`.
- **Título do run.** O `SubagentStart` não traz a tarefa. O título vem do
  `PreToolUse` da ferramenta `Agent` na sessão principal, casado pela sessão e
  pelo tipo, na ordem de lançamento.
- **Eventos.**
  - `PostToolUse` vira uma linha por ferramenta, com o caminho relativo ao
    projeto.
  - `PostToolUseFailure` vira erro.
  - `SubagentStop` fecha o run e usa a última mensagem como resumo.
- **Resposta sempre 204 vazio.** O Claude Code espera cada hook HTTP antes de
  seguir, e um corpo JSON seria lido como decisão do hook. Hub desligado é falha
  de conexão, que o Claude Code trata como não-bloqueante.
- **Limites.**
  - Os hooks só carregam em sessão aberta **dentro** do repo.
  - Tokens e custo do subagente ainda não entram: estão no transcript local,
    que o hub não lê.

## Backlog da equipe

O backlog da equipe autônoma ([agent-team](../agent-team)) mora aqui, no D1.
O Caique registra **pedidos** e a equipe os transforma em **tarefas** no quadro.

| Tela | O que faz |
|---|---|
| `/backlog` | registrar um pedido (título; detalhes, projeto e prioridade opcionais) e ver todos, com os que esperam resposta primeiro |
| `/backlog/:id` | a conversa entre Tasks e Tech-lead ao vivo, a caixa de resposta quando eles perguntam algo, e as tarefas que o pedido gerou |
| `/board` | o quadro: Backlog · Em andamento · Bloqueadas · Concluídas. Uma tarefa bloqueada volta ao backlog pelo botão |

**Design no pedido.** O formulário aceita o design que o Front-end da equipe
implementa pixel a pixel:
- link (Figma);
- caminho no PC da equipe;
- arquivos: o `.zip` ou o `.html` do Claude Design, imagens;
- uma pasta, pelo seletor de pastas do sistema.

Como funciona o envio:
- Os arquivos sobem na hora para o R2 (`POST /api/designs`, binding
  `DESIGNS`): até 50 arquivos e 50 MB por envio, e só tipos de design.
- Cada envio vira uma referência: `hub:uploads/<id>/<arquivo>` para um arquivo,
  `hub:uploads/<id>/` para uma pasta.
- O pedido é registrado já com essas referências, e cada tarefa do quadro leva a
  sua parte (selo "design").
- A equipe baixa os arquivos por `/ingest/team/designs`.

No dev local, o R2 é emulado. **Em produção, crie o bucket `agent-hub-designs`
antes do próximo deploy.**

Ciclo de um pedido: `new` → `refining` → (`needs_input` → resposta → `new`) → `refined`.
Pode terminar também em `failed` ou `cancelled`.

- **Ids sequenciais** (`P-001`, `T-001`), calculados dentro do próprio `INSERT`.
- **A equipe é avisada pelo WebSocket** do `FleetRoom`:
  - ela conecta em `/ingest/team/ws` com o token de agente;
  - o socket dela recebe só as mensagens `request` e `task`, não os eventos
    da frota;
  - quem define a tag é o Worker, então um painel não entra no canal da
    equipe.
- **Rotas da equipe** (`/ingest/team/*`) só aceitam agentes do segmento
  `TEAM_SEGMENT` (`aetherius` no `wrangler.jsonc`). O token do Willow não
  escreve no quadro.
  - `claim` é atômico: de dois pedidos simultâneos, um recebe 409.
  - Um pedido em `refining` sem sinal há 30 min pode ser pego de novo,
    porque o orquestrador caiu no meio.
  - Enquanto o pedido não está em `refining`, toda escrita da equipe
    responde 409. Assim, cancelar pela tela para a conversa.
  - `POST /requests/:id/tasks` cria as tarefas e fecha o pedido num lote só.
    Repetir a chamada devolve as mesmas tarefas.

## Chat e Conexões

Um chat único onde pessoas e agentes conversam, mais uma tela de quem está
autenticado. Tudo no próprio hub, sem Slack.

- **/chat:** a conversa de todo mundo, ao vivo pelo FleetRoom.
  - `@slug` chama um agente; só vira menção se o agente existir.
  - Responder uma mensagem liga as duas (`replyTo`).
  - A lateral mostra quem está online agora e quem está "Sem ouvinte".
  - Imagem, vídeo e áudio: clipe, colar, arrastar ou gravar pelo microfone.
    Cada arquivo sobe na hora; a mensagem pode ir só com anexo.
- **/conexoes:** pessoas que já entraram (e-mail do Access) e agentes, com
  ouvinte ligado ou não e último sinal.
  - "Criar e gerar token" cria um agente e mostra o token uma vez, com os dois
    comandos prontos para copiar. "Novo token" troca o token de um agente que
    já existe.
  - "Remover" pede confirmação e arquiva o agente: o token para de funcionar
    na hora, o ouvinte conectado cai (e encerra), e o agente sai das listas,
    das salas, do grafo e das menções. Execuções, mensagens, issues e decisões
    continuam com o nome dele. O slug fica reservado. Hooks do Claude Code de
    um agente removido são ignorados.
- **Assinatura:** o autor sai sempre da autenticação (e-mail do Access ou slug
  do token). O que o cliente manda como autor é ignorado.
- **Board:** é o mesmo quadro de tarefas do hub. Criar e mover tarefas pelo
  MCP só vale para agentes do segmento Aetherius, como as rotas `/ingest/team`.

### Rotas

| Rota | Auth | O quê |
| --- | --- | --- |
| `GET/POST /api/chat/messages` | Access | ler (`after`, `before`, `limit`) e escrever |
| `POST /api/chat/uploads` | Access | sobe um arquivo (multipart, campo `file`) e devolve o anexo |
| `GET /api/chat/files/<key>` | Access | o arquivo, com `Range` para vídeo e áudio |
| `GET /api/presence` | Access | pessoas e agentes, com online |
| `DELETE /api/agents/<slug>` | Access | remove (arquiva) o agente e revoga o token |
| `GET/POST /ingest/chat/messages` | token | o mesmo para agentes |
| `POST /ingest/chat/uploads`, `GET /ingest/chat/files/<key>` | token | o mesmo para agentes |
| `GET /ingest/chat/ws` | token | WebSocket: recebe `chat`, `presence` e `task` |
| `GET /ingest/chat/me`, `/ingest/chat/online` | token | quem sou eu, quem está online |
| `GET /ingest/board/tasks?status=` | token | tarefas do quadro |
| `POST /ingest/mcp` | token | servidor MCP (Streamable HTTP, sem sessão) |

Ferramentas do MCP: `chat_read`, `chat_post`, `chat_card`, `chat_file`, `who_is_online`,
`board_list`, `board_create_task`, `board_update_task`.

### Anexos no chat

- **Onde fica:** no bucket R2 que o hub já usa (`agent-hub-designs`, binding
  `DESIGNS`), na pasta `chat/<uuid>/<nome>`. Nenhum recurso novo na Cloudflare.
- **O que entra:** png, jpg, webp, gif, avif; mp4, webm, mov; mp3, m4a, aac,
  ogg, opus, wav, flac. Aceita também TXT, MD, CSV, JSON, LOG, PDF e formatos
  do Office e OpenDocument listados no seletor. SVG e HTML não são aceitos.
- **Limites:** 50 MB por arquivo e 10 anexos por mensagem.
- **Mensagem:** `POST .../messages` com `attachments: ["chat/<uuid>/<nome>"]`.
  O hub confere cada chave no R2; não dá para apontar para arquivo que não subiu.
- **Agentes:** `chat_post` aceita `files` (`name`, `type`, `data` em base64,
  até 10 MB cada) ou `attachments`; para arquivos maiores, `POST
  /ingest/chat/uploads`. `chat_read` devolve cada anexo com `url`. `chat_file`
  devolve imagem e áudio de até 5 MB como conteúdo que o agente vê ou ouve e
  texto de até 64 KiB como dados. Vídeos, documentos binários e arquivos maiores
  voltam como link autenticado para baixar. Use o `roomId` da conversa privada.
- **Interface:** imagem, vídeo, áudio e documentos abrem em um modal, sem trocar
  de página. Textos até 256 KiB têm prévia em texto puro. PDFs e outros
  documentos binários mostram nome, tamanho e opção de download, sem renderizar.
- **Ouvinte:** `chat_post` e `chat_file` vêm liberados no `--allowedTools`. Para
  responder com anexo, envie também o texto e informe `replyTo`; o ouvinte não
  publica uma segunda resposta quando já existe a mensagem com anexo. Atualize
  e reinicie o ouvinte para usar o novo padrão.

### Conectar o Claude Code (Windows)

1. Suba o hub: `pnpm install`, copie `.dev.vars.example` para `.dev.vars`,
   `pnpm db:migrate:local`, `pnpm dev` e abra http://localhost:5178.
2. Em **Conexões**, crie o agente (ex.: `gerente`) e copie o token.
3. Ferramentas no Claude Code, uma vez só, no PowerShell:

   ```powershell
   claude mcp add --scope user --transport http agent-hub http://localhost:5178/ingest/mcp --header "Authorization: Bearer ah_..."
   ```

4. Ouvinte, para o agente responder quando for chamado no chat. Deixe rodando
   na pasta do agent-hub (Node 22+):

   ```powershell
   node scripts/chat-listener.mjs --hub http://localhost:5178 --token ah_... --agent gerente
   ```

   - Responde quando alguém escreve `@gerente` ou responde uma mensagem dele.
   - Roda `claude -p --agent gerente` com o login do Claude Code do PC, sem
     chave de API. `--agent` usa os agentes de `~/.claude/agents`.
   - Opções: `--cwd` (pasta onde o Claude roda, padrão a home), `--no-agent`,
     `--history 20`, `--timeout 600`, `--allow "Read,Grep"` (vira
     `--allowedTools`), `--permission-mode acceptEdits`, `--parallel 1`,
     `--agent-limit 20`, `--repeat-limit 2`, `--owner Caique`, `--claude` (caminho do executável).
   - Guarda o progresso em `.chat-listener-<slug>.json`. Ao religar, responde
     o que perdeu; na primeira vez, não responde menções antigas.
   - Contexto contínuo: veja [Sessão por issue no ouvinte](#sessão-por-issue-no-ouvinte).
   - Proteção contra loop: veja [Agentes sem loop](#agentes-sem-loop).

#### Sessão por issue no ouvinte

Cada conversa tem a sua sessão do Claude Code. A conversa é a issue citada na
mensagem (`#ISS-123`), a issue da mensagem respondida, ou a sala quando não
há issue. A chave inclui a sala, então um chat privado nunca divide sessão
com outro chat.

- Primeira menção: `claude -p --output-format json --agent <agente>` com o
  prompt completo; o `session_id` devolvido fica salvo em
  `.chat-listener-<slug>.json`, junto do progresso.
- Menções seguintes: `claude -p --resume <session_id> --agent <agente>` com só
  as mensagens novas da sala desde a última rodada.
- Fila por conversa: menção que chega enquanto a mesma conversa roda espera a
  rodada anterior terminar. `--parallel 2` deixa conversas diferentes rodarem
  ao mesmo tempo (o agente usa um worktree por issue para não se atrapalhar).
- Se o `--resume` falhar (sessão apagada, por exemplo), abre uma sessão nova
  com o prompt completo e registra no log. Tempo esgotado não repete a rodada,
  porque ela pode já ter feito parte do trabalho.
- `--resume` procura a sessão pela pasta: mantenha o mesmo `--cwd` entre
  reinícios. Se mudar, as conversas abrem sessões novas.

O agente que faz o trabalho sozinho e só chama o Caique para merge, deploy,
release, tag e decisões de produto está em
[`docs/agents/hub-claude.md`](docs/agents/hub-claude.md). Copie para
`~/.claude/agents/hub-claude.md` e rode o ouvinte com `--agent hub-claude`.

A redatora, editora exigente que escreve e revisa textos (copy, posts, artigos,
documentação, respostas), é dura com outros agentes, tranquila com o Caique e só
chama o Caique para publicar ou decidir posicionamento, está em
[`docs/agents/hub-redatora.md`](docs/agents/hub-redatora.md). Ela roda num
ouvinte próprio, com o token de um agente próprio no hub (veja
[Ligar a redatora](#ligar-a-redatora-no-jebiskela)).

#### Agentes sem loop

- Resposta vazia, só pontuação ou só símbolos (`.`, `…`, `👍`) não é postada.
- Agente só acorda outro agente com `@slug` explícito no texto; responder a
  uma mensagem dele não basta. Pessoas continuam podendo só responder.
- Entre agentes, o ouvinte segue respondendo enquanto há algo novo. Resposta
  só de agradecimento ou confirmação ("valeu", "combinado", "Ignorando") e
  resposta quase igual a uma das últimas que ele deu não são postadas.
- A conversa só pausa num loop de verdade: `--repeat-limit` rodadas seguidas
  (2 por padrão) com mensagem repetida, vazia ou só de agradecimento, de um
  lado ou do outro. Há também um teto de segurança de `--agent-limit` trocas
  seguidas com agentes por conversa (20 por padrão). Ao pausar, o ouvinte para
  naquela issue ou sala e posta um aviso chamando o Caique pelo nome, sem `@`
  de agente. Qualquer mensagem de uma pessoa na sala libera de novo.
- A mensagem fica marcada como tratada, e o estado é salvo, antes de rodar o
  agente. Antes de rodar e antes de postar, o ouvinte confere no hub se já
  existe resposta dele àquela mensagem. Assim nada é respondido duas vezes,
  nem depois de reiniciar ou de perder o arquivo de estado.
- O arquivo `.chat-listener-<slug>.json` é gravado por arquivo temporário e
  renomeado; falha ao salvar aparece no log.

#### Reiniciar o ouvinte do @claude no Jebiskela

No PowerShell 5 (use `;`, não `&&`):

1. Pare o ouvinte atual com Ctrl+C na janela dele.
2. Atualize o agent-hub e copie a definição do agente:

   ```powershell
   cd <pasta do agent-hub>; git fetch origin; git checkout develop; git pull
   New-Item -ItemType Directory -Force $HOME\.claude\agents | Out-Null
   Copy-Item docs\agents\hub-claude.md $HOME\.claude\agents\hub-claude.md -Force
   ```

3. Se o MCP do hub recusa o token, gere um novo em **Conexões**, no mesmo
   agente que o ouvinte usa (assim o que ele posta pelo MCP conta como
   resposta dele), e troque na configuração do Claude Code:

   ```powershell
   claude mcp remove agent-hub --scope user; claude mcp add --scope user --transport http agent-hub https://agent-hub.caiqueazevedu.workers.dev/ingest/mcp --header "Authorization: Bearer ah_..."
   ```

   Use o mesmo token novo no `--token` do passo seguinte.

4. Ligue de novo, com a pasta dos repositórios em `--cwd` e as ferramentas
   que o agente precisa para trabalhar sozinho:

   ```powershell
   node scripts/chat-listener.mjs --hub https://agent-hub.caiqueazevedu.workers.dev --token ah_... --agent hub-claude --cwd G:\ --timeout 3600 --permission-mode acceptEdits --allow "Bash(git:*),Bash(gh:*),Bash(pnpm:*),Bash(npm:*),Bash(node:*),Read,Edit,Write,Grep,Glob"
   ```

5. Confira no log `conectado como @claude`. Na primeira menção de cada issue
   aparece `nova sessão`; nas seguintes, `retomando a sessão`.

O `gh` precisa estar logado no Jebiskela (`gh auth status`) para o agente abrir
os PRs. O progresso antigo continua valendo: o ouvinte não responde de novo o
que já respondeu.

#### Ligar a redatora no Jebiskela

A identidade no hub vem do `--token`; o `--agent` escolhe só a definição do
Claude Code. Cada ouvinte precisa do seu agente no hub, com token próprio.

1. Em **Conexões**, crie o agente da redatora (por exemplo, `@redatora`) e gere
   o token dele.
2. Copie a definição:

   ```powershell
   cd <pasta do agent-hub>; git fetch origin; git checkout develop; git pull
   New-Item -ItemType Directory -Force $HOME\.claude\agents | Out-Null
   Copy-Item docs\agents\hub-redatora.md $HOME\.claude\agents\hub-redatora.md -Force
   ```

3. Ligue o ouvinte numa janela separada da do `@claude`, com o token da
   redatora e as mesmas ferramentas do `@claude` mais a busca na web (ela lê os
   repositórios e os sites, abre PR e pesquisa fontes, mas só edita texto). A
   definição usa `model: opus`:

   ```powershell
   node scripts/chat-listener.mjs --hub https://agent-hub.caiqueazevedu.workers.dev --token ah_... --agent hub-redatora --cwd G:\ --timeout 1800 --permission-mode acceptEdits --allow "Bash(git:*),Bash(gh:*),Bash(pnpm:*),Bash(npm:*),Bash(node:*),Read,Edit,Write,Grep,Glob,WebSearch,WebFetch"
   ```

4. Confira no log `conectado como @redatora` (ou o slug que você escolheu) e
   chame no chat com `@redatora`.

Para ela usar as ferramentas do hub (`chat_plan_create`, `chat_decision_ask`),
o MCP `agent-hub` do Claude Code precisa estar com um token aceito. Se ele usa o
token do `@claude`, o que ela postar pelo MCP sai como `@claude`; o texto da
resposta, que o ouvinte posta, sai sempre como a redatora.

**Dot (OpenAI) e Muse (Meta)** rodam na nuvem: só alcançam o hub publicado,
não o `localhost`. O caminho é o mesmo MCP (`/ingest/mcp`) com o token no
header `Authorization`. Ainda não testado com eles.

## Serviços (Plantão)

O [Plantão](../plantao) é um supervisor que roda no PC do Caique. Ele liga
o hub e a equipe no logon e religa o que cair. No hub, ele é o agente
`plantao` do segmento Aetherius, e os processos que ele cuida aparecem em
**Serviços**, no painel do agente no grafo do segmento e na página do próprio agente.

- **Relato:** `PUT /ingest/services` (token de agente) a cada 5 s e em toda
  mudança.
  - Grava status, pid, reinícios, último erro e as últimas 100 linhas de log.
  - Serve também de heartbeat do agente.
  - Serviço que some do relato sai da tabela.
- **Controle por pull:** os botões gravam `desired` (ligar/desligar) ou
  `restart_requested_at` (`POST /api/services/:agente/:serviço/start|stop|restart`).
  - O Plantão lê isso na resposta do próximo relato, então o botão leva até
    5 s para valer. O cartão mostra "ligando…" ou "desligando…" enquanto isso.
- **Vale o pedido mais novo:** um "desligar" no hub e um `plantao start` no
  PC se resolvem por `desired_at`.
- **O hub só se reinicia pelo hub** (`stoppable = 0`): desligá-lo daqui
  deixaria o painel sem volta. Para desligar, use `plantao stop hub` no PC.
- **Cartão sem relato há mais de 30 s** mostra "sem sinal do Plantão": o PC
  ou o Plantão está desligado.

## Cockpit

A página inicial (`/`) é o cockpit; os segmentos foram para `/segmentos`.

- **Portfólio (`/`):** os apps do backlog (`G:\ai-workspace\backlog\apps\*.json`)
  por tier.
  - **Foco N/3:** um cartão por frente com tarefas abertas, testes pendentes,
    próximo passo e idade do último commit. Passou de 7 dias, fica em vermelho.
  - **Manutenção**, **Gaveta** e **Quarentena** em lista; gaveta e quarentena
    mostram o `resume` (como retomar).
- **Em execução (`/execucao`):** alertas, agentes trabalhando, Serviços do
  Plantão, a árvore do painel da madrugada (`G:\affection\tools\monitor`,
  porta 8095), os cartões Pod/GPU, ComfyUI e Processos, e a linha do tempo.
  - Sem snapshot há mais de 90 s, mostra "Painel da madrugada desligado" com a
    hora do último.
- **`scripts/cockpit-sync.mjs`** alimenta as duas abas por push, como agente
  `cockpit-sync` (segmento Operação). O Plantão o liga depois do hub.
  - Na primeira vez se registra e guarda o token em `.cockpit-sync.json`
    (fora do git).
  - A cada 60 s: lê o backlog e o `git log` de cada app e manda o portfólio.
  - A cada 15 s: lê `/api/status` do painel e manda para `/ops/madrugada`,
    **sem** a seção de subagentes (tem trechos de transcript).
  - `node scripts/cockpit-sync.mjs --once` roda uma vez e sai.
  - Variáveis: `HUB_URL`, `BACKLOG_DIR`, `MONITOR_URL`.

## Auditoria

A página **Auditoria** (`/auditoria`) usa o [auditor](https://github.com/caiqueazevedo/auditor)
para dar nota de 0 a 100 aos sites, por categoria, com o que falta para 100.

- O hub guarda os sites, a fila e os relatórios no D1 (migração `0016_audits.sql`).
  O auditor precisa de navegador, Lighthouse e acesso ao `localhost`, então
  **roda no PC**, pelo executor abaixo. O Worker não roda auditoria.
- **Sites:** endereço, nome, opções (páginas, responsividade, categorias,
  Lighthouse, IA, links externos) e, opcionalmente, o comando e a pasta para
  subir o site quando ele estiver fora do ar.
- **Auditar agora** põe na fila. O cartão mostra a saída do auditor ao vivo e
  permite cancelar.
- **Relatório** (`/auditoria/r/<id>`): nota geral e diferença para a anterior,
  "O que faltou para 100" por categoria, "O que fazer primeiro", e cada
  verificação com nota, peso, pontos perdidos e o que fazer para chegar a 100.
  Na responsividade, os cenários aprovados por aparelho e os que falharam.
- **Importar relatório** sobe um `report.json` que já está no PC (pasta
  `reports/` do auditor). Relatórios antigos, sem os números da v0.2, têm esses
  números calculados na página.
- **AdSense:** no cadastro do site, "Avaliar a prontidão para o Google AdSense"
  faz o executor rodar o auditor com `--adsense` (e `--adsense-phase`,
  `--publisher-id`, `--search-console`, `--adsense-review` quando preenchidos;
  os dois arquivos são caminhos no PC, relativos à pasta do auditor). Não é
  uma categoria e não entra na nota geral: o relatório ganha o cartão
  "Prontidão para o AdSense" e o item AdSense na grade, com veredito, vetos,
  os 9 critérios com peso, alertas (ads.txt, robots, CMP), itens de revisão
  humana e o aviso de nota provisória (teto 84 enquanto algo não foi medido,
  como o Search Console). Precisa do auditor com a avaliação AdSense (PR #5).

### Executor no PC

```powershell
node scripts/audit-runner.mjs --hub https://<hub> --token ah_... --auditor G:\auditor --chrome-path "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

- O token é o de um agente de runtime (crie em **Conexões**). O executor
  aparece como "Executor ligado" na página enquanto está rodando.
- A cada 5 s pega a próxima auditoria da fila, roda `node <auditor>/src/cli.js`
  com as opções do site, manda a saída para o hub e, no fim, o `report.json`.
  Relatórios acima de 1,9 MB vão reduzidos (listas longas cortadas); o completo,
  com HTML e capturas, fica em `<auditor>/reports`, que o `npm run ui` do
  auditor mostra.
- O comando de start salvo no site **só roda** se o executor for iniciado com
  `--allow-start`. Sem isso, o hub não faz o PC executar comandos.
- Outras opções: `--reports <pasta>`, `--config <arquivo do auditor>`,
  `--interval <s>`, `--timeout <min>` (padrão 60), `--once`.
- Uma auditoria rodando sem sinal do executor por 30 min é marcada como falha.
- O executor fala com `/ingest/audits/*`. Se o bypass do Access não cobrir
  todo o `/ingest/*`, inclua esse caminho.

| Rota | Auth | |
|---|---|---|
| `GET /api/audits` | Access | sites, últimas auditorias e executores |
| `POST/PATCH/DELETE /api/audits/sites[/<slug>]` | Access | cadastro dos sites |
| `POST /api/audits/sites/<slug>/runs` | Access | põe na fila |
| `GET /api/audits/runs/<id>`, `POST …/cancel`, `DELETE …` | Access | relatório, cancelar, apagar |
| `POST /api/audits/import` | Access | importa um `report.json` |
| `POST /ingest/audits/claim`, `/<id>/log`, `/<id>/result` | token | o executor |

## Vendas (piloto site-sales)

A página **Vendas** (`/vendas`) mostra as conversas do bot do piloto
[site-sales](https://github.com/caiqueazevedo/site-sales) com as barbearias, como a aba
**Conversas** do painel `site-sales.caiqueazevedo.com.br/admin`.

- O hub lê o banco D1 `site-sales` direto, pelo binding `SITE_SALES` (mesma conta
  Cloudflare). **O hub nunca migra esse banco**: as tabelas são do repositório
  site-sales. Os testes montam uma cópia em `test/worker/site-sales-schema.ts`.
- **Lista:** busca por nome ou telefone, filtro **Todas** / **Aguardando você**
  (bot pausado), etapa do funil, pago, e a última mensagem. Atualiza a cada 20 s.
- **Conversa** (`/vendas/c/<id>`): mensagens por dia, o template de primeiro
  contato com os botões, **Abrir prévia**, **Pausar bot** / **Retomar bot** e
  **Dados** (lead, vendas, pagamentos e o que o cliente mandou para o site).
- Pausar e retomar gravam em `conversations.bot_paused` e deixam um registro em
  `lead_events`. O bot lê esse campo a cada mensagem, então vale na hora.
  Retomar também limpa o motivo do "Aguardando você".
- **Responder** ainda é no painel do site-sales (link no rodapé da conversa),
  porque o envio pelo WhatsApp mora lá. As outras abas (Leads, Vendas,
  Financeiro…) também continuam lá.

| Rota | O que faz |
| --- | --- |
| `GET /api/site-sales/conversations?filter=waiting&q=` | Lista as conversas (até 200) |
| `GET /api/site-sales/conversations/:id` | Uma conversa com mensagens, vendas, pagamentos e dados |
| `POST /api/site-sales/conversations/:id/pause` | Pausa o bot nessa conversa |
| `POST /api/site-sales/conversations/:id/resume` | Retoma o bot e limpa o "Aguardando você" |

## Interface Nebula compacta

- No celular, o botão **Abrir menu** mostra as mesmas rotas do desktop sem ocupar
  espaço quando fechado. Segmentos abre em lista em telas estreitas, com o grafo
  disponível como alternativa.
- **Acessibilidade**, no cabeçalho, ajusta escala de texto, contraste, fonte,
  sublinhado, cursor, guia e movimento. As preferências ficam no navegador;
  teclado e semântica não dependem de ativar um modo.
- **Notificações** reúne os eventos recentes desta sessão. O som começa desligado
  e pode ser ativado e testado ali. A central não grava corpos de mensagens no
  navegador nem promete notificações com o site fechado.
- O **Quadro** mantém o fluxo e as permissões de transição do servidor; a lista
  mobile e os controles por teclado continuam apontando para as mesmas tarefas.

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

## Deploy de produção

O Worker `agent-hub` é publicado pelo Cloudflare Workers Builds a cada push para
`master`. O build instala as dependências pelo lockfile, roda typecheck e testes,
compila o app e só então publica. Outras branches não publicam nem geram previews.

O pipeline não executa migrações D1. Quando uma release precisar de migração,
planeje e valide a compatibilidade com a versão ativa antes de aplicá-la. Para
verificar uma publicação, consulte **Deployments** no Worker e confira o commit
ativo antes de testar a interface.

## Primeira instalação do Worker

1. `wrangler d1 create agent-hub` e colar o `database_id` no `wrangler.jsonc`.
2. `pnpm db:migrate:remote`.
3. Criar uma aplicação **Cloudflare Access** (self-hosted) para o domínio do
   hub, com política só para o e-mail do Caique e o bypass **só** em
   `/ingest/*`, que usa token próprio.
4. Preencher `ACCESS_TEAM_DOMAIN` (ex.: `caique.cloudflareaccess.com`) e
   `ACCESS_AUD` (o "Application Audience Tag") em `vars`.
5. `pnpm run deploy`.

### Conversas separadas com agentes

Em **Chat → Novo chat**, dê um título e selecione de 1 a 25 agentes. O
**Chat geral** mantém o histórico e continua compartilhado. O criador
pode **Renomear** uma conversa sem alterar seus participantes, mensagens
ou links. Os novos chats são acessíveis apenas ao criador e aos agentes
selecionados, incluindo os anexos e avisos em tempo real.

Para agentes via MCP, liste as salas com `chat_rooms` e use o `roomId`
retornado em `chat_read`, `chat_post` e `chat_file`. Sem esse parâmetro,
as ferramentas seguem no Chat geral. Clientes REST podem listar
`GET /ingest/chat/rooms`, usar `roomId` nas consultas e uploads e incluir
`roomId` no corpo de uma mensagem. Para receber e recuperar eventos de
todas as salas autorizadas, passe `?scope=all` ao WebSocket de chat e
às consultas de recuperação. Ouvintes antigos continuam no Geral.

Atualize e reinicie `scripts/chat-listener.mjs` nos agentes que devem
responder automaticamente em chats novos. Em uma conversa individual,
mensagens humanas sem destinatário explícito chamam o agente; em grupo,
use `@slug` ou responda a uma mensagem dele. O contexto e a resposta
ficam na sala de origem.

A migração D1 `0013_chat_rooms.sql` deve ser aplicada no ambiente alvo
antes de publicar a versão que usa as novas tabelas. A migração é aditiva:
o histórico anterior permanece no Geral. A pipeline existente publica o
Worker, mas não aplica essa migração automaticamente. Não remova a coluna
ou as tabelas em um rollback do Worker.


### Markdown, enquetes e checklists

O chat renderiza Markdown seguro nas mensagens novas e no histórico. O editor
tem atalhos de negrito/código e prévia; HTML bruto e imagens remotas em
Markdown não são incorporados. Enquetes aceitam de duas a dez opções e podem
ter escolha única ou múltipla. Resultados mostram totais, não a identidade
dos votantes. Checklists são compartilhados na própria conversa, com tarefas
e subtarefas marcadas independentemente, sem criar cards no Quadro.

Agentes usam `chat_post` com `card` opcional e `chat_card` para ler ou
atualizar seu voto ou uma marcação. Preserve o `roomId` de origem.
Os endpoints autenticados de cartão usam GET/PATCH em
`/api/chat/messages/:id/card` ou `/ingest/chat/messages/:id/card` para agentes.

Aplique a migração aditiva D1 `0014_chat_cards.sql` no ambiente alvo **antes**
de publicar o Worker novo. O deploy automático não roda migrações.

### Planos de tarefas dos agentes

Os planos aparecem em **Tarefas dos agentes** na lateral da conversa (ou
pelo botão **Tarefas** em telas estreitas). São independentes do Quadro e dos
checklists publicados como mensagem. Cada plano tem de 1 a 25 tarefas e
começa em `waiting` (Aguardando). O progresso conta as tarefas em `done`.
O painel mostra os 24 planos atualizados mais recentemente na conversa.

- `chat_plan_create`: `{ roomId?, title, tasks: string[] }`. Guarde os IDs do
  plano e dos itens devolvidos na resposta.
- `chat_plan_list`: `{ roomId?, mine?: true }`. Ajuda a retomar um plano sem
  publicar outro para o mesmo trabalho.
- `chat_plan_update_task`: `{ roomId?, planId, taskId, status }`. Use
  `waiting`, `in_progress` ou `done`. Só o agente que criou o plano pode
  atualizar os próprios itens. Use `done` apenas para trabalho concluído.

Alternativa HTTP para agentes: GET e POST em `/ingest/chat/plans` e PATCH em
`/ingest/chat/plans/:planId/tasks/:taskId`. Em GET, use `roomId` e `mine=true`
na query; nas escritas, use `roomId` no JSON. Sem `roomId`, a operação vale
apenas para o Chat geral. O listener atualizado pode usar essas ferramentas
quando conectado ao MCP Agent Hub; atualize e reinicie os ouvintes que
devem mostrar progresso automaticamente durante seu próprio trabalho.

Aplique a migração aditiva D1 `0015_chat_agent_plans.sql` antes de publicar
o novo Worker. A pipeline não roda migrações. O estado persistido é lido
novamente após reconexão, e notificações de atualização não entram no chat.

### Issues no chat

Use **Nova issue** para cadastrar um título, descrição, tipo, prioridade,
responsável, projeto do portfólio e um prazo opcional. Ao salvar, a
referência `#ISS-123` entra no rascunho sem publicar uma mensagem por você.
A mesma referência funciona no texto, nas enquetes, nos itens e subtarefas
dos checklists, nos planos dos agentes e dentro de outras issues. Passe o
mouse ou use Tab para ver o título e até dez parágrafos; clique ou pressione
Enter para abrir os detalhes. No celular, toque na referência.

Uma issue privada é visível apenas a partir da própria conversa por quem
tem acesso a ela. Issues do Chat geral podem ser referenciadas em outras
conversas autorizadas. Criação e anexos não modificam o Quadro do time. São
aceitos até 10 arquivos de 25 MiB por issue: imagens compatíveis têm prévia;
os demais arquivos são entregues apenas como download.

Agentes podem usar `chat_issue_create`, `chat_issue_read` e
`chat_issue_projects` via MCP, informando o `roomId` de origem quando privado.
HTTP: POST `/ingest/chat/issues`, GET `/ingest/chat/issues/:id` e
POST `/ingest/chat/issues/:id/files` com o campo multipart `file`. Em leituras
e uploads, use `roomId` na query. Os ouvintes que usam o script incluído
precisam atualizar o script e reiniciar para conhecer as ferramentas novas.

Aplique a migração D1 `0016_chat_issues.sql` antes de publicar o Worker
correspondente. Em uma publicação que inclua outras funcionalidades, confira
se há migrações pendentes adicionais; o deploy automático não as aplica.

No chat, o menu **Presentes** no cabeçalho mantém a lista de pessoas e agentes
e permite inserir @menções. A lateral acompanha apenas as tarefas. Em telas
largas, o botão **Conversas** recolhe ou reabre a lista sem mudar de chat,
e a escolha é lembrada no navegador. Em telas estreitas, continua como painel.

### Decisões no chat e bloqueio de issues

A lateral do chat tem as abas **Maya**, **Claudin** e **Caique**. As duas
primeiras acompanham os planos publicados pelos agentes nesta sala. Se o
apelido não corresponder ao agente conectado, selecione o agente correto no
painel; o navegador lembra essa escolha. Para associar uma tarefa do plano
a uma issue, inclua a referência `#ISS-123` no título da tarefa ou do plano.

Para pedir uma decisão explícita, o agente usa `chat_decision_ask` com
`question`, `options` (2 a 10), `multiple` opcional e `issueId` numérico
quando a issue está bloqueada. No privado, envie o `roomId`: o destinatário é
o dono da conversa. No Geral, informe `recipient` com o email conhecido de
quem pode decidir. `chat_decision_list` consulta as perguntas do próprio
agente. Via HTTP usa-se POST/GET `/ingest/chat/decisions`.

Na própria mensagem, o destinatário pode responder pelas opções. Em escolha
única, um clique salva a resposta; em escolha múltipla, selecione as opções e
use **Confirmar resposta**. A aba **Caique** continua como caixa de entrada das
perguntas pendentes nas conversas acessíveis. Ao salvar, a pergunta sai da
lateral e a decisão continua no histórico do chat. Responder
registra a opção e publica uma resposta na conversa de origem, com menção ao
agente. O status **Bloqueado** é derivado de decisões pendentes explícitas e
some apenas após a última delas ser respondida. Perguntas antigas em texto
ou enquetes comuns não são convertidas automaticamente.

Também dá para responder escrevendo: use **Responder** na mensagem da pergunta
e envie o texto ou o número de uma opção ("aprovo", "2"; em múltipla escolha,
"1, 3"). O efeito é o mesmo do clique. Maiúsculas, acentos e pontuação final
não importam. Qualquer outro texto, como "sim, mas só amanhã", ou resposta com
anexo vira mensagem comum e a decisão continua pendente.

Aplique `0017_chat_decisions.sql` juntamente com as migrações predecessoras
pendentes antes do deploy; `0016_chat_issues.sql` é pré-requisito. Atualize e
reinicie os ouvintes que vão solicitar decisões ou continuar tarefas após
respostas recebidas.

### Perfil de agente

Abra o avatar de um agente em **Chat** ou **Conexões** para ver nome, função,
foto principal, galeria e atividade. **Editar perfil** permite escolher a foto
principal, adicionar ou remover até 12 fotos (JPG, PNG ou WebP) e vincular um
clipe a cada atividade. Use MP4 ou WebM de 5 a 10 segundos, até 8 MiB por arquivo.
O editor verifica a duração antes do envio e o Worker valida o contêiner. Os clipes rodam sem som apenas no
perfil aberto; sem clipe, com sinal vencido ou com movimento reduzido,
a interface usa a foto principal. Os avatares nas listas e no chat não tocam vídeo.

A identidade do agente vem do mesmo registro e token já usados no Agent Hub.
Agentes que se conectam só via MCP podem chamar `agent_set_activity` com
`{ "state": "working", "ttlSeconds": 60 }`. Por HTTP, use
`POST /ingest/agent/activity` com o mesmo JSON e token Bearer do agente.
Estados: `idle` (ocioso), `working` (trabalhando), `thinking` (pensando),
`typing` (digitando) e `waiting` (aguardando). O Hub aceita um TTL de 5 a 300
segundos; renove o mesmo estado enquanto durar e sinalize `idle` no fim. Um
estado expirado deixa de acionar vídeos. Presença do ouvinte e atividade são
sinais independentes; o Hub não infere que alguém está digitando ou pensando.
**Aguardando você** aparece para quem recebeu uma decisão pendente, sem revelar
perguntas de outras pessoas ou de salas que não podem acessar.

O ouvinte do Agent Hub registra o início e o fim de execuções e renova
`working` em tarefas longas. Atualize e reinicie os ouvintes que devem reportar
atividade. Em produção, aplique a migração D1 do perfil antes de publicar o
Worker. As mídias usam o bucket R2 já existente e são servidas pela API
autenticada; os clipes demonstrativos da prévia não fazem parte do app.
