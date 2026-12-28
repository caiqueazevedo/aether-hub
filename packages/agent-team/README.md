# Agent Team

Equipe autônoma de agentes que leva tarefas de um backlog até uma branch
entregue (e, com `--push`, um PR rascunho) num repositório. Fase 1 do
[plano-mestre](../ai-workspace/content/projetos/agent-hub/geral/equipe-autonoma/index.md):
MVP assistido, rodado sob comando, com o Caique olhando.

O painel é o [Agent Hub](../agent-hub): a equipe é o segmento **Aetherius**, com
um agente do hub por papel. **Pausar** e **Desligar** funcionam de verdade em
cada especialista.

## A equipe

| Agente (slug no hub) | Modelo | Papel | Controle |
|---|---|---|---|
| **Tech-lead** (`team`) | Fable | lê as listas de tarefas e delega, planeja tarefas de várias áreas ou complexas, decide a zona cinzenta da revisão | pausá-lo para a equipe |
| **Front-end** (`team-front-end`) | Opus (complexidade ≥ 3) / Sonnet (1–2) | interface, componentes, acessibilidade, identidade visual | pausa ou desliga |
| **Back-end** (`team-back-end`) | idem | API, dados, migrações, regras de negócio | pausa ou desliga |
| **Cloud** (`team-cloud`) | idem | infraestrutura como código, build, CI. **Nunca faz deploy** | pausa ou desliga |
| **Tasks** (`team-tasks`) | Sonnet | refina a demanda, quebra as grandes, devolve a pergunta se estiver vaga | só observação |
| **Documentation** (`team-docs`) | Sonnet | task doc no ai-workspace, corpo do PR, README e `docs/` do repo | só observação |

Os especialistas usam o subagente interno `explorer` (Sonnet, só leitura) para
buscas; ele aparece como linhas "↳" no ao vivo de quem o chamou.

## Princípio

**O fluxo é código; os modelos entram só onde há julgamento.** Uma máquina de
estados (`src/tasks/state-machine.ts`) move a tarefa. Cada fase persiste a
transição antes de agir, então uma queda ou uma pausa retoma de onde parou.

```
backlog → preparing → refining ─┬─ vaga   → blocked (com a pergunta do Tasks)
                                └─ grande → split (cria T-filhas; fim)
        → [designing] → context → [planning] → implementing (por área, em ordem) → verifying → reviewing → deciding
                                                          ▲                │                      │
                                                          └──── fixing ◄───┴──────────────────────┘
        deciding → documenting → delivering → done                    (qualquer fase) → blocked
```

| Fase | Quem | O que acontece |
|---|---|---|
| preparing | código | worktree `<repo>/.worktrees/<id>` na branch `agent/<id>-<slug>`, `setup` do projeto |
| refining | Tasks | critérios de aceite, áreas, complexidade; ou uma pergunta; ou a quebra em filhas. Pula se a tarefa já traz os três |
| designing | código | só em tarefa com design: monta `.design/` na worktree (referências, spec, assets). Ver [Design pixel perfect](#design-pixel-perfect) |
| context | Graph | `graphify update` (só AST, sem LLM) + `query --budget` + `affected` dos símbolos citados no brief |
| planning | Tech-lead | só com complexidade ≥ 3 ou mais de uma área: passos por área, ordem, contratos entre áreas. O código reprova plano sem critérios |
| implementing | um especialista por vez, na ordem do plano | código + testes + commit na mesma worktree; cada um só edita a sua área |
| verifying | código | comandos do `.claude/quality.json` do repo; falha é reexecutada uma vez (instável). Com design, e só se estiver verde: a checagem visual |
| reviewing | cada especialista, em **sessão nova** | revisa o diff com foco na sua área; achados com severidade 1–5, marcados com a área |
| deciding | código → Tech-lead | vermelho ou achado ≥ 4 → correção; só achados 3 → Tech-lead decide; senão segue |
| fixing | o especialista dono, **sessão retomada** | achado vai para a área que o apontou; falha de teste vai para a área dona dos arquivos citados (senão a última implementada). O código conta as rodadas e bloqueia se uma rodada não melhorar nada |
| documenting | Documentation | README/`docs/` na worktree, e em saída estruturada: slug, funcionalidade, Problema/Solução/Descrição Técnica e corpo do PR |
| delivering | código | branch; com `--push`, push + `gh pr create --draft`. Grava a task doc no ai-workspace. **Nunca merge** |

## Áreas

Cada projeto em `team.config.ts` declara o dono de cada caminho, em globs:

```ts
areas: {
  'front-end': ['src/web/**', 'index.html', 'public/**'],
  'back-end': ['src/worker/**', 'src/shared/**', 'migrations/**', 'test/worker/**', 'scripts/**'],
  cloud: ['wrangler.jsonc', 'vite.config.ts', 'vitest.config.ts', 'tsconfig*.json', '.github/**'],
},
shared: ['package.json', 'pnpm-lock.yaml'],   // qualquer especialista edita
docs: ['README.md', 'docs/**', '*.md'],       // da Documentation
workspace: 'G:/ai-workspace/content/projetos/agent-hub',
```

O mapa decide três coisas: quais áreas o Tasks pode escolher, para quem vai uma
falha de teste, e o que cada especialista pode editar. Uma edição fora da área
é negada com o motivo, e o especialista diz no resumo o que precisa mudar. Esse
resumo vira um **pedido** ao dono da área, que o atende retomando a própria
sessão. Um achado de revisão vai para o dono do arquivo que ele cita.

## Design pixel perfect

Uma tarefa pode trazer o design que o Front-end implementa fielmente (campo
`design` no frontmatter, `--design` no `task add`, ou o link dentro da lista do
`intake`):

| Origem | O que passar | O que a equipe obtém |
|---|---|---|
| **Figma** | o link de cada frame (botão direito → *Copy link to selection*) | PNG do frame, spec com os valores exatos das camadas, ícones em SVG, imagens |
| **Claude Design** | o `.zip` ou o `.html` do *Export*, e as larguras em `design_viewports` (padrão `1440x900`) | o próprio HTML/CSS, a referência renderizada no Edge e a spec lida do DOM |
| qualquer ferramenta | uma pasta com um PNG por tela (`desktop@2x.png`) e os assets em `assets/` | referência e assets, sem spec |

- **Figma:** precisa de um token pessoal com escopo `file_content:read` em
  `AGENT_TEAM_FIGMA_TOKEN`. Só o orquestrador o usa. Os arquivos ficam em cache
  em `state/design-cache/` pela versão do arquivo, e uma retentativa não gasta
  chamada: assento View ou Collab tem 20 por mês.
- **O link de handoff do Claude Design ainda não é aceito:** o formato não é
  documentado. Use o *Export*.
- **Pedido do hub:** o formulário de `/backlog` aceita link, caminho no PC,
  arquivos (`.zip`, `.html`, imagens) e uma pasta do sistema.
  - Quando o Tasks detalha o pedido, entrega cada referência à tarefa que a
    implementa, e o código confere: nada inventado, nada perdido. Com uma
    tarefa só de Front-end, o que ele deixou de fora vai para ela.
  - O que foi enviado ao hub (`hub:uploads/…`) é baixado para
    `state/design-uploads/`, uma vez só, e daí segue como qualquer design
    local.

**Como funciona:**
1. `designing` monta `.design/` na worktree. Um `.gitignore` de `*` dentro dela
   garante que nada disso chega a um commit.
2. O Front-end roda em **Opus**, com a seção de design no prompt: ler as
   referências, usar os valores da spec, não aproximar. Ele escreve um
   **harness** por tela (`.design/preview/<tela>.html`) com a UI real e o
   conteúdo do design. De `.design/`, só `preview/` é gravável para ele.
3. **As referências ficam fixadas.** O hash de cada imagem-alvo é gravado no
   intake (ou na retomada, numa tarefa anterior a isso) e conferido antes da
   checagem e nos próprios bytes comparados. Referência alterada, apagada ou
   sem hash bloqueia a tarefa: o audit do git não vê `.design/`, e um teste que
   "atualiza o snapshot" passaria.
4. Depois dos testes verdes, o código sobe o servidor de preview do projeto
   (`preview.command`, numa porta livre, com o ambiente sem credenciais), abre
   cada harness no Edge no tamanho da tela e compara com o `pixelmatch`.
   - O harness só carrega `.design/preview/` e os scripts de dados do
     protótipo: a referência, as páginas do design e os assets ficam
     bloqueados.
   - Reprova se:
     - a diferença passa do limite: 0,5% para Claude Design, que é o mesmo
       motor de renderização; 2% para Figma e imagens;
     - o tamanho não bate;
     - a página tem erro.
   - **Tela aceita:** quando o que falta não é do front-end (dado que a API
     ainda não tem, por exemplo), o Caique aceita a diferença de uma tela:
     `pnpm run team design accept T-003 segment-pogo --reason "…"`.
     - Vale só para a tarefa bloqueada pela checagem, e até a diferença medida,
       arredondada para cima em 0,1 ponto.
     - A tarefa volta para a checagem, e a tela passa enquanto não piorar.
     - O aceite aparece no hub, na revisão, na task doc e no PR.
5. A reprovação volta ao Front-end, que retoma a sessão com o relatório: a %
   por tela, as regiões que mais diferem (grade de 32 px) e os recortes
   referência × implementação. O loop segue enquanto a diferença cair pelo
   menos 10% por rodada, até `visual.maxRounds` (5).
6. Na revisão, o Front-end compara as imagens em sessão nova: desvio
   perceptível é severidade 4, sutil é 3. A % vai para o PR e para a task doc.
   A evidência de cada rodada fica em `state/visual/<tarefa>/`.

## Uso

```bash
pnpm install
pnpm run team doctor            # confere chave, hub, backlog e os 6 tokens, graphify, gh, repos
pnpm run team hub-connect       # registra os agentes no segmento do hub (idempotente)
pnpm run team watch             # de plantão: detalha os pedidos do hub e trabalha o quadro sozinha
pnpm run team watch --push      # idem, entregando com push da branch e PR rascunho
pnpm run team intake lista.md --project agent-hub   # o Tech-lead lê a lista e cria as tarefas
pnpm run team task add --project agent-hub --title "..." --brief-file brief.md
pnpm run team task add --project agent-hub --title "..." --design "https://www.figma.com/design/…?node-id=12-34"
pnpm run team status            # tarefas, fase, gasto e voltas
pnpm run team run --all         # a equipe segue pela fila até acabar (ou até uma pausa)
pnpm run team run               # só a próxima tarefa
pnpm run team run --task T-001  # uma tarefa específica
pnpm run team run --push        # entrega com push da branch e PR rascunho
pnpm run team backlog import    # uma vez: sobe os tasks/*.md da fase 1 para o quadro do hub
```

> É `pnpm run team`, não `pnpm team`: `team` é um comando nativo do npm.

`hub-connect` registra os que faltam e atualiza nome, descrição e segmento dos
que já têm token. Os tokens ficam em `state/hub.json` (fora do git). O token do
formato antigo (`{ token }`) vira o do Tech-lead, que mantém o slug `team` e o
histórico.

A chave de API da equipe fica em `AGENT_TEAM_ANTHROPIC_API_KEY`. O Agent SDK
exige chave de API; ele não usa o login do claude.ai. O custo sai dessa chave,
fora da assinatura.

## Backlog

O backlog mora no **hub**: pedidos em `/backlog`, tarefas no quadro em
`/board`. O orquestrador lê e grava pelo `/ingest/team/*`, com o token do
Tech-lead, que precisa estar no segmento da equipe.

- Por trás há uma `TaskStore` (`src/tasks/store.ts`):
  - a `HubTaskStore` é a de verdade. Ela não falha aberto: se o hub não
    responde, a tarefa não anda, porque o status dela não pôde ser gravado;
  - a `FileTaskStore` guarda os `tasks/*.md` da fase 1 e continua valendo
    com `--no-hub` e nos testes.

**Pedidos.** O Caique registra um pedido na tela, mesmo incompleto, e o hub
avisa a equipe pelo WebSocket. O `watch` pega o pedido e o **Tasks**
(Sonnet, só leitura) o detalha conversando com o **Tech-lead** (Fable, só
leitura):

```
Tasks lê o pedido e a conversa ─┬─ claro  → tarefas no quadro, pedido "refined"
                                └─ dúvida → perguntas ao Tech-lead
Tech-lead responde lendo o repo ─┬─ respondeu tudo → nova rodada do Tasks
                                 └─ só o Caique decide → pergunta na tela (needs_input)
```

- A conversa fica no hub (`request_messages`): a resposta do Caique volta o
  pedido para a fila, e a rodada seguinte lê tudo o que já foi dito.
- O código cuida de:
  - até `refineRounds` (3) rodadas; depois, pergunta ao Caique o que ficou
    em aberto;
  - teto de `budget.perRequestUsd` (US$ 2) por pedido, somando as retomadas;
  - tarefa sem área ou sem critério volta para o Tasks corrigir;
  - título que já está no quadro não se repete;
  - projeto fora do `team.config.ts` → pedido `failed`.
- As tarefas nascem refinadas, então a fase `refining` do run as pula.
- Pedido cancelado na tela no meio da conversa → a próxima escrita da equipe
  recebe 409 e ela para ali.

**`watch`.** Dois laços no mesmo processo:
- **pedidos**, um de cada vez, na ordem de chegada;
- **fila** (`runQueue`), acordada quando surgem tarefas.

Refinar um pedido não espera a tarefa que está rodando. A cada (re)conexão
os dois releem o hub, e um poll de 60 s cobre um socket que morreu calado.
Tech-lead pausado ou teto do dia → não pega nada novo. Ctrl+C uma vez espera
o que está rodando; duas vezes sai já, e o próximo `watch` retoma do estado
salvo.

**Listas:** `intake` entrega uma lista (markdown, do jeito que vier) ao
Tech-lead. É uma chamada Fable por lista, com leitura do repo e nenhuma
escrita. Ele devolve as tarefas com áreas, complexidade, critérios e
prioridade.
- O código grava as tarefas já refinadas no quadro, então o Tasks não as lê
  de novo.
- Item vago vira tarefa `blocked`, com a pergunta do Tech-lead como motivo.
- Título repetido não duplica.
- Itens dependentes (a API e a tela que a usa) viram uma tarefa só, de duas
  áreas, porque tarefas separadas não veem o código uma da outra até o merge.

Outras regras:
- `complexity`, `areas` e `criteria` são opcionais: o Tasks preenche o que
  faltar. O que o Caique escreve prevalece.
- Demanda com entregas independentes vira tarefas filhas (`parent`) no backlog,
  e a mãe fica `split`.
- Nomes de símbolos entre crases (`` `AgentView` ``) viram consultas de impacto
  no grafo.
- **Tarefa bloqueada**, dois caminhos:
  - **Retomar de onde parou:** `pnpm run team task resume T-003`. Serve quando
    a causa era de fora e já foi resolvida.
    - A tarefa volta para a fase em que bloqueou, e a fila pega na próxima
      passada.
    - Se o bloqueio foi de limite (rodadas, teto), ela ganha exatamente mais
      uma tentativa.
  - **Recomeçar:** clicar em "Voltar para o backlog" no quadro. A tarefa
    recomeça na mesma worktree, com sessões novas e o contador de rodadas
    zerado.
- `tasks/lessons.md` vai para os especialistas em toda tarefa.

## Controles

- O **Tech-lead** é o checkpoint entre fases: pausado, a tarefa para na
  próxima fase; desligado, ela bloqueia.
- Antes de dar trabalho a um especialista, o código lê o controle **dele**:
  pausado → a tarefa pausa e o próximo `run` retoma nele, sem refazer as
  outras áreas; desligado → a tarefa bloqueia com "Front-end desligado".
- Desligar um agente no meio de um run aborta esse run em até 15 s. O que ele
  já gastou é cobrado pelo uso transmitido, porque o SDK não reporta custo de um
  run abortado.
- Tasks e Documentation são só observação; quem os para é o Tech-lead.
- Hub fora do ar não para nada, porque o controle falha aberto.
- **Teto do dia pausa, não bloqueia:** o próximo `run` retoma de onde parou. O
  teto da tarefa bloqueia, porque a tarefa passou do que valia.
- **Problema da API pausa, não bloqueia.** Isso vale para falta de crédito,
  limite de taxa, API sobrecarregada e chave recusada.
  - A tarefa fica na fase em que estava, e o `watch` tenta de novo a cada
    passada da fila (1 min).
  - Com o crédito de volta, retoma sozinha. Uma chave corrigida exige
    reiniciar o `watch`.
  - Um erro de API desconhecido bloqueia, porque não passaria sozinho.
- **`run --all`:** segue pela fila por prioridade, passando por tarefas
  bloqueadas e divididas, e para na primeira pausa. A linha do tempo do
  Tech-lead mostra cada entrega de trabalho ("Tech-lead → Front-end:
  implementar").

## Segurança

- **Isolamento:** worktree por tarefa. A equipe nunca toca a branch base, nunca
  faz merge e só faz push com `--push`.
- **Uma decisão só por chamada de ferramenta** (`judgeTool` em
  `src/agents/permissions.ts`), com o perfil de quem pede:
  - Tech-lead e Tasks só leem;
  - especialistas editam só a sua área e os compartilhados, usam Bash e o
    `explorer`;
  - Documentation edita só os docs do projeto (`docs` no config: README,
    `docs/`, `*.md` da raiz) e usa Bash para commitar;
  - PowerShell (que no Windows contornaria a política de Bash), web e
    ferramentas desconhecidas são negadas;
  - a exceção é a ferramenta de resposta estruturada do SDK.
- **Tudo dentro da worktree:**
  - Read, Edit, Write, Grep e Glob têm o caminho checado;
  - no Bash, caminho absoluto, `~`, `../` e expansão de variável (`$VAR`,
    `%VAR%`) são recusados.
  - Um `cat` permitido não lê o histórico do PowerShell, o `~/.ssh` nem os
    tokens do hub.
  - A task doc no ai-workspace é gravada pelo **código**, não pelo agente.
- **Bash:**
  - **Só um pedaço do bash é aceito**, onde o que está escrito é o que roda:
    - palavras simples, globs e strings entre aspas simples;
    - aspas duplas sem `$`, crase ou `\`;
    - separadores `&&`, `||`, `|`, `;` e quebra de linha;
    - os redirecionamentos inofensivos `2>&1` e `2>/dev/null`.
  - **O resto é recusado com o motivo**, e o agente reescreve o comando:
    - `$`, `\`, chaves, parênteses, `[`, `!`, `#` e heredoc;
    - `&` em segundo plano;
    - redirecionamento para arquivo;
    - glob em arquivo oculto (`.e?v`).
  - **A denylist vale por comando**, como foi digitado e sem aspas
    (`.e""nv` é `.env`). A mensagem de commit fica de fora, só num
    `git commit`.
  - **Cada comando precisa estar na allowlist.**
  - **`pnpm run` só roda scripts nomeados**, e o **corpo** do script no
    `package.json` (com pre/post e os hooks do `install`) passa pela denylist:
    `pnpm run deploy` é `wrangler deploy`.
  - As listas ficam em `team.config.ts`.
  - **É uma grade de proteção, não um sandbox.** Um agente escreve testes e roda
    `pnpm test`, então consegue executar código arbitrário. O filtro barra
    atalhos e acidentes; isolamento de verdade (usuário restrito ou container)
    é trabalho futuro.
- **Auditoria depois de cada run:** cada agente começa com a árvore limpa, e no
  fim o código confere tudo o que mudou na worktree, commitado ou não. Mudança
  fora do que o perfil pode escrever bloqueia a tarefa, venha de um Edit, de
  um script ou de um teste. O que sobrou sem commit é commitado em nome do
  agente.
- **Sem credenciais:** o que um agente roda não acha o login do wrangler nem o
  do `gh` (`XDG_CONFIG_HOME` e `GH_CONFIG_DIR` apontam para
  `state/agent-sandbox`), e o git dele não tem credential helper: commita, mas
  não autentica em remoto.
  - Vale também para o que o orquestrador roda sobre o código dos agentes: os
    comandos do `quality.json` e o servidor de preview.
  - Só o `deliver` (push e PR) usa o ambiente completo.
- **Segredos:** `.env*` bloqueado. O ambiente dos agentes recebe só o básico do
  sistema e a chave, nenhuma outra variável do host.
- **Configuração carregada:** só `settingSources: ['project']`. Os hooks e o
  `CLAUDE.md` do repo alvo valem; os hooks globais do usuário (auto-sync do
  workspace com push) não disparam por agente.
- **Orçamento:** teto por tarefa e por dia (`team.config.ts`). Cada agente
  recebe no máximo o que sobra (`maxBudgetUsd`). Numa sessão retomada, conta só
  o gasto novo, porque o SDK reporta o custo acumulado da sessão.

## Desenvolvimento

```bash
pnpm test        # vitest: regras, áreas, infra, e run-task de ponta a ponta com runner falso e git real
pnpm typecheck
pnpm lint
```

O SDK fica atrás de `AgentRunner` (`src/agents/runner.ts`). Os testes de
`run-task` usam um runner roteirizado por papel e propósito, que edita e
commita de verdade numa worktree temporária, e um hub falso por agente, sem
gastar API.
