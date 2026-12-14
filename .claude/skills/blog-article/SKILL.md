---
name: blog-article
description: Escreve um artigo autoral em PT-BR para o blog do auditor (content/blog). Use quando pedirem um novo artigo, post ou texto para o blog sobre qualidade de sites, auditoria, responsividade, acessibilidade, SEO, velocidade, segurança ou LGPD.
---

# Artigo para o blog do auditor

O blog explica, em português do Brasil, os temas que o auditor avalia. Cada artigo é autoral: o texto, a estrutura, os exemplos e a opinião são nossos.

## Antes de escrever

1. Leia `content/blog/` inteiro. Não repita um tema já coberto; se o assunto encostar em outro artigo, linke para ele (`/blog/<slug>`).
2. Leia as verificações relacionadas em `src/audits/` para que o artigo bata com o que a ferramenta realmente mede. Se o artigo citar uma nota, um peso ou um limite da ferramenta, confira o valor no código.
3. Pesquise o tema em fontes primárias (W3C/WCAG, MDN, web.dev, documentação oficial, leis em planalto.gov.br, estudos com metodologia publicada). Outros artigos de blog servem para ver o que já foi dito e achar uma abordagem diferente, nunca como texto de partida.

## Regras de autoria

- Não copie nem parafraseie de perto nenhum trecho de outro artigo. Escreva a partir do seu entendimento, com exemplos próprios (código, cenários, números da nossa ferramenta).
- Citações literais só quando a redação exata importa (o texto de um critério da WCAG, um artigo de lei). Use aspas, no máximo duas ou três frases curtas por artigo, sempre com a fonte.
- Todo fato específico que vem de um estudo, norma ou artigo especializado (um número, um limite, uma data, um resultado) leva a fonte em link no próprio parágrafo e entra na lista de fontes no fim.
- Só cite uma fonte que você abriu e leu nesta sessão, e só o que ela diz de fato. Se não conseguiu abrir, não cite: reformule sem o dado ou procure outra fonte.
- Conhecimento geral de desenvolvimento web (o que é CSS, como funciona um media query) não precisa de fonte.
- Nada de números inventados, depoimentos fictícios ou "segundo especialistas" sem nome.

## Formato

Arquivo `content/blog/<slug>.md`, slug em minúsculas com hífens, sem acento. Começa com o frontmatter:

```
---
title: Título claro, sem caixa alta em todas as palavras
description: Uma frase de até 160 caracteres que resume o artigo.
date: AAAA-MM-DD
author: Equipe auditor
tags: [responsividade, acessibilidade]
---
```

Depois o corpo em Markdown, só com o que o renderizador do projeto suporta (`src/web/markdown.js`): títulos `##` e `###`, parágrafos, listas com `-` ou `1.`, citações com `>`, blocos de código com crases triplas, `código` inline, **negrito**, *itálico* e links `[texto](url)`. Sem HTML, tabelas ou imagens.

Estrutura sugerida:

1. Abertura de dois ou três parágrafos com o problema concreto (o que o leitor vê quebrar).
2. Seções `##` que explicam a causa, como detectar e como corrigir, com um exemplo de código curto.
3. Uma seção "Como o auditor avalia" ligando o tema às verificações e à nota (confira no código).
4. Uma seção final `## Fontes` com uma lista de links no formato `- [Título da página](url), organização`.

Tamanho: entre 700 e 1.300 palavras. Tom direto, de colega experiente para colega; frases curtas; sem jargão sem explicação; sem emojis.

## Antes de entregar

- Releia procurando trechos que lembrem demais uma fonte e reescreva.
- Confira que cada link da seção Fontes foi aberto e sustenta o que o texto afirma.
- Rode `npm test`: o teste do blog valida o frontmatter e o Markdown de todos os artigos.
