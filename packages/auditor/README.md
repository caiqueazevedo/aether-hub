# auditor

Audita um site e dá uma nota de 0 a 100 para cada categoria, mais uma nota geral ponderada e uma lista de melhorias ordenada pelo que mais vale a pena fazer primeiro.

Se o site não estiver no ar, a ferramenta roda o comando de start, espera ele responder, navega pelas páginas (links internos e sitemap), audita e desliga o servidor no final.

## Categorias

| Categoria | O que verifica | Ferramentas |
|---|---|---|
| SEO | título, description, H1, hierarquia, canonical, idioma, Open Graph, JSON-LD, noindex | próprio + Lighthouse |
| Segurança | cabeçalhos (CSP, HSTS, framing, nosniff), cookies, conteúdo misto, formulários, arquivos expostos (.env, .git), source maps, CORS | próprio |
| Velocidade | LCP, CLS, TBT, FCP, Speed Index, TTFB, peso, compressão, cache, scripts bloqueantes | Lighthouse + próprio |
| Acessibilidade | regras WCAG | axe-core + Lighthouse |
| Técnico | robots.txt, sitemap, status, links quebrados, redirects e cadeias, soft 404, charset, hreflang | próprio |
| Privacidade/LGPD | rastreadores, aviso de consentimento, rastreio antes do aceite, política de privacidade, terceiros, cookies de terceiros | próprio |
| Mobile | viewport, zoom, rolagem lateral, áreas de toque, fonte mínima | Playwright + Lighthouse |
| Responsividade | 53 telas (celular, tablet, desktop e TV em retrato e paisagem, mais zoom do navegador, escala do sistema, zoom de tela e fonte do aparelho): rolagem lateral, conteúdo cortado, palavras e links longos, fontes que crescem com o zoom, fonte mínima, texto escondido, imagens que estouram, distorcem ou borram, barras fixas que cobrem a tela | Playwright |
| Imagens | alt, quebradas, peso, formato, dimensões, lazy loading, width/height | próprio + Lighthouse |
| Código | erros e avisos no console, requisições falhando, dependências vulneráveis | Playwright + npm audit + Lighthouse |
| Usabilidade | navegação, CTA, texto de links, página 404, favicon, rodapé, formulários longos, revisão visual por IA | próprio + Claude |
| Texto | conteúdo raso, legibilidade, frases longas, texto provisório, duplicado, revisão por IA | próprio + Claude |

Cada verificação tem peso, impacto (crítico, alto, médio, baixo) e esforço (baixo, médio, alto). A nota da categoria é a média ponderada das verificações; a nota geral é a média ponderada das categorias (pesos em `weights`). A prioridade de cada melhoria é `ganho na nota geral × impacto ÷ esforço`.

## Instalação

```bash
npm install
npx playwright install chromium
```

### Qual navegador é usado

A ferramenta tenta, nesta ordem, e usa o primeiro que abrir:

1. o caminho passado em `--chrome-path` ou em `browser.executablePath` (ou `browser.chromePath`) na configuração; se ele for informado, só ele é tentado;
2. a variável de ambiente `CHROME_PATH`;
3. o Chromium baixado pelo Playwright;
4. o Chrome, Chromium ou Edge instalado no sistema, nos caminhos padrão do Windows, macOS e Linux.

O Lighthouse usa o mesmo navegador e, se ele não abrir, tenta os outros da lista. No Windows, se o Chromium do Playwright falhar (por exemplo com erro de configuração lado a lado, "SxS"), a ferramenta passa sozinha para o Chrome instalado. Para fixar um navegador:

```powershell
npx auditor http://localhost:3000 --chrome-path "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

Configurações só da sua máquina podem ficar em arquivos `*.local.json`, que o git ignora.

Sem nenhum navegador a ferramenta roda em modo estático: sem JavaScript, sem Lighthouse, sem axe e sem medidas de layout. As verificações que dependem disso aparecem como "não avaliado" e não contam na nota.

Para Texto e Usabilidade com IA, faça login com `ant auth login` ou defina `ANTHROPIC_API_KEY`. Sem credenciais, essas categorias usam só as heurísticas.

## Interface

```bash
npm run ui
# ou
npx auditor serve --port 4400 --reports reports
```

Abre em `http://localhost:4400` uma interface simples (provisória) para:

- rodar uma auditoria pelo formulário e acompanhar o andamento;
- ver cada relatório: nota geral, quanto cada categoria deixou de somar, o que fazer primeiro;
- abrir cada categoria com todas as verificações, a nota, o peso, os pontos perdidos e o que falta para chegar a 100; na Responsividade, a matriz de telas × verificações e as capturas;
- ler o blog (`/blog`) e a explicação do cálculo (`/sobre`).

A interface só aceita acessos do próprio computador e exige o token do formulário, porque ela pode rodar o comando de start informado.

## Uso

```bash
npx auditor http://localhost:3000 --start "npm run dev" --cwd ../meu-site
npx auditor --config site-audit.config.json
npx auditor https://exemplo.com.br --only seo,security --max-pages 50
```

`--responsive quick` mede só as 14 telas principais e `--responsive off` desliga a medição.

Os relatórios ficam em `reports/<data>/report.html` e `report.json`. Com `--min-score 70` o comando sai com código 1 se a nota geral ficar abaixo de 70, para usar em CI.

### Prontidão para o AdSense

```bash
npx auditor https://tools.codes --adsense --adsense-phase 1 --search-console ./search-console --adsense-review adsense-review.json
```

Avaliação à parte da nota geral, com inventário completo (todos os sitemaps do robots.txt e dos índices, até `adsense.maxPages`). Resultado em `report.adsense`:

- **Vetos** (`vetoes`): propriedade verificada em todas as URLs, política do programa por lista, conteúdo copiado e páginas enganosas (só com revisão humana), smoke test (só na Fase 3) e política de privacidade com os cookies de anúncios do Google.
- **9 critérios** (`criteria`) com pesos 25/20/15/10/10/5/5/5/5. Critério sem dados sai da conta e a nota fica provisória com teto de 84.
- **Veredito** (`verdict`): abaixo de 60 não reenviar, 60 a 74 corrigir primeiro, 75 a 84 reenvio condicional, 85+ pronto. Qualquer veto bloqueia.
- **Revisão humana** (`review.pending`): listada à parte. As decisões vão num JSON: `{ "items": [{ "id": "copied-content", "status": "cleared" }, { "id": "deceptive-pages", "status": "confirmed", "note": "…" }] }`.
- **Search Console**: arquivo JSON `{ "clicks": 0, "impressions": 0, "indexedPages": 0 }`, o `Chart.csv`/`Gráfico.csv` exportado do relatório de desempenho ou do de páginas, ou uma pasta com esses arquivos.
- **Search Console por conta de serviço**: sem arquivo, o auditor consulta a API com `adsense.searchConsoleServiceAccount` (caminho do JSON da chave) ou `GOOGLE_APPLICATION_CREDENTIALS`. Traz cliques e impressões dos últimos 28 dias, com 3 dias de atraso dos dados; páginas indexadas continuam vindo só do arquivo. A propriedade padrão é `sc-domain:<domínio>`; para propriedade de prefixo de URL, use `adsense.searchConsoleProperty` (ex.: `https://tools.codes/`). Para configurar uma vez:
  1. No Google Cloud, ative a **Google Search Console API** no projeto.
  2. Crie uma conta de serviço e gere uma chave JSON. Guarde fora do repositório (o `.gitignore` já ignora `*service-account*.json`).
  3. No Search Console, em **Configurações → Usuários e permissões**, adicione o `client_email` da conta de serviço como usuário **Restrito**.
- **Alertas** (não vetam): ads.txt, robots.txt bloqueando os robôs do Google, CMP para Europa e Reino Unido, noindex no sitemap e inventário cortado.

Demonstração com um site cheio de problemas de propósito:

```bash
npm run demo
```

## Configuração

`site-audit.config.json` (caminhos relativos ao arquivo):

```json
{
  "url": "http://localhost:3000",
  "start": { "command": "npm run dev", "cwd": ".", "timeoutMs": 120000, "env": {} },
  "browser": { "enabled": true, "executablePath": null, "headless": true },
  "crawl": { "maxPages": 20, "include": ["/precos"], "exclude": ["/admin"], "useSitemap": true },
  "lighthouse": { "enabled": true, "pages": 3, "formFactor": "mobile" },
  "responsive": { "preset": "full", "pages": 3, "concurrency": 4, "classes": null, "only": null, "screenshots": true },
  "links": { "checkExternal": true, "maxExternal": 100 },
  "ai": { "enabled": "auto", "model": "claude-opus-5-5", "maxPages": 5 },
  "project": { "dir": ".", "npmAudit": true },
  "adsense": {
    "enabled": false, "phase": 1, "publisherId": "ca-pub-…", "maxPages": 1000,
    "tools": [], "guides": [], "exclude": [], "catalog": "catalogo.json",
    "searchConsole": "search-console/", "review": "adsense-review.json",
    "smoke": [{ "name": "Comprimir PDF", "url": "/comprimir-pdf", "file": "pdf", "trigger": "button#processar" }],
    "policy": { "extra": [{ "id": "minha-lista", "name": "Termo proibido", "pattern": "regex" }], "ignore": [] },
    "ai": true
  },
  "categories": null,
  "weights": { "seo": 12, "security": 12, "performance": 12, "accessibility": 10, "technical": 10, "privacy": 8, "mobile": 8, "responsive": 10, "images": 7, "code": 7, "usability": 7, "text": 7 },
  "output": { "dir": "reports", "formats": ["html", "json"] }
}
```

## Estrutura

- `src/core`: configuração, start do site, HTTP e cálculo das notas
- `src/crawl`: navegação com Playwright ou modo estático, extração do DOM
- `src/tools`: integrações (Lighthouse, axe, npm audit, verificação de links, Claude)
- `src/audits`: uma auditoria por categoria, cada uma devolvendo verificações com nota de 0 a 1
- `src/responsive`: telas simuladas, medição dentro da página e notas da Responsividade
- `src/adsense`: prontidão para o AdSense (inventário, vetos, critérios, veredito, smoke test)
- `src/report`: relatório HTML e JSON
- `src/web`: interface local (servidor sem framework, telas, Markdown do blog)
- `content/blog`: artigos do blog em Markdown

## Blog

Os artigos ficam em `content/blog/<slug>.md`. Para escrever um novo, use o agente `blog-writer` (`.claude/agents/blog-writer.md`), que segue a skill `.claude/skills/blog-article/SKILL.md`: texto autoral, fontes primárias abertas e citadas, formato validado por `npm test`.

Cada auditoria exporta `{ id, name, run(context) }`. Trocar uma ferramenta por uma própria é trocar o que está em `src/tools` ou a auditoria inteira, sem mexer no resto.

## Testes

```bash
npm test
```
