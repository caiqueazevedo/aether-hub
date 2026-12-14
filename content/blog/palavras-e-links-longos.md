---
title: A palavra que não cabe: links, códigos e textos sem espaço que quebram o layout no celular
description: Por que URLs, códigos Pix, hashes e e-mails longos empurram a página para fora da tela e como resolver com overflow-wrap, hyphens e min-width: 0.
date: 2026-12-14
author: Equipe auditor
tags: [responsividade, css, mobile]
---

Você testou a página no celular, estava tudo certo, e uma semana depois alguém manda um print com a tela "dançando" para os lados. O culpado quase nunca é uma imagem ou uma tabela. É um texto: o código Pix copia e cola que o cliente colou num comentário, o link de rastreio que o sistema imprime por extenso no e-mail de pedido, o `atendimento.financeiro.regional@empresa.com.br` no rodapé, um hash de transação, um "kkkkkkkkkkkkkkkkkkkkkkkkkkkk" numa avaliação.

Todos têm a mesma característica: são uma sequência longa de caracteres sem nenhum espaço. Num desktop, cabem com folga. Numa tela de 360 pixels, não cabem em lugar nenhum. E o navegador, por padrão, prefere deixar o texto vazar a cortá-lo no meio.

O resultado aparece de dois jeitos: rolagem horizontal na página inteira, ou um pedaço do texto sumindo atrás da borda quando alguém colocou `overflow-x: hidden` no `body` para "resolver".

## Por que o navegador não quebra sozinho

A regra padrão de quebra de linha é conservadora: o navegador só quebra onde existe uma oportunidade de quebra, como um espaço ou um hífen. Uma palavra sem esses pontos é tratada como um bloco indivisível. Se ela é maior que a linha, o navegador a coloca sozinha numa linha e deixa sobrar para fora.

Faz sentido como padrão. Quebrar "responsabilidade" em "responsabili" e "dade" sem critério piora a leitura. O problema é que URLs, códigos e e-mails não são palavras de verdade, e a regra pensada para prosa vira armadilha para eles.

Vale lembrar que o critério de reflow da WCAG pede que o conteúdo funcione sem rolagem nas duas direções numa largura equivalente a 320 pixels CSS, o que corresponde a uma janela de 1280 pixels com zoom de 400% ([W3C, Understanding 1.4.10 Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)). Um único link longo basta para reprovar a página nesse teste.

## As ferramentas do CSS, uma a uma

### overflow-wrap: break-word e anywhere

É a primeira coisa a aplicar. As duas formas só quebram a palavra quando ela não cabe inteira numa linha, então o texto normal continua intacto. A diferença entre elas é sutil e importa: com `anywhere`, os pontos de quebra entram no cálculo da largura mínima do conteúdo (o min-content); com `break-word`, não entram ([MDN, overflow-wrap](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow-wrap)).

Na prática, isso decide se um item flexível ou uma célula de grid consegue encolher. Com `break-word`, o navegador ainda acha que o item precisa ter a largura da palavra inteira. Com `anywhere`, ele sabe que pode ficar estreito. Por isso nossa preferência é `anywhere` como padrão para blocos de texto:

```css
p, li, td, dd, blockquote, figcaption {
  overflow-wrap: anywhere;
}
```

### word-break: break-all

Aqui a lógica muda. Em vez de quebrar só o que não cabe, `break-all` permite quebrar entre quaisquer dois caracteres, exceto em chinês, japonês e coreano, e corta exatamente no ponto em que o texto passaria da borda, mesmo que a palavra coubesse inteira na linha seguinte ([MDN, word-break](https://developer.mozilla.org/en-US/docs/Web/CSS/word-break)).

Em prosa, isso deixa o texto cheio de palavras partidas sem motivo. Em um campo que só mostra um hash ou um código Pix, é exatamente o comportamento desejado: o bloco ocupa todas as linhas por igual e ninguém precisa ler aquilo como texto corrido.

```css
.codigo-pix,
.hash-transacao {
  word-break: break-all;
}
```

O valor `word-break: break-word` ainda funciona, mas está marcado como obsoleto e equivale a `overflow-wrap: anywhere` ([MDN, word-break](https://developer.mozilla.org/en-US/docs/Web/CSS/word-break)). Prefira escrever a forma nova.

### hyphens: auto e o atributo lang

Para palavras de verdade, as compostas enormes do alemão ou termos técnicos longos em português, o ideal é a hifenização: o navegador quebra em sílabas e coloca o hífen. Só que ele só faz isso quando o idioma está declarado no atributo `lang` e existe um dicionário de hifenização disponível para aquele idioma ([MDN, hyphens](https://developer.mozilla.org/en-US/docs/Web/CSS/hyphens)).

```css
/* exige lang="pt-BR" (ou o idioma certo) no html */
.artigo {
  hyphens: auto;
  overflow-wrap: anywhere; /* rede de segurança */
}
```

Não conte só com o hífen. Se o dicionário não existir no navegador da pessoa, nada é quebrado. Por isso o `overflow-wrap` fica junto, como rede de segurança. E `hyphens` não ajuda em nada com URL nem com código, que não têm sílabas.

### O elemento wbr

Quando você controla o texto e sabe onde quebrar, o HTML tem o elemento wbr, uma oportunidade de quebra invisível que se comporta como um espaço de largura zero e não acrescenta hífen ([MDN, wbr](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/wbr)). A mesma página cita a recomendação de quebrar URLs antes da pontuação, para que um ponto ou uma barra no fim da linha não pareça o fim do endereço. É útil em textos fixos de template; para conteúdo vindo do usuário, o CSS resolve melhor.

## O caso que engana todo mundo: min-width em flex e grid

Você aplicou `overflow-wrap`, mas o card continua vazando. Quase sempre o texto está dentro de um item de flexbox ou grid. Nesses itens, `min-width: auto` não vale zero: se não houver outra medida definida, o mínimo é o tamanho min-content do conteúdo ([MDN, min-width](https://developer.mozilla.org/en-US/docs/Web/CSS/min-width)). Ou seja, o item se recusa a ficar mais estreito que a palavra mais longa dentro dele.

```css
.card {
  display: flex;
  gap: 1rem;
}

.card__texto {
  flex: 1;
  min-width: 0; /* deixa o item encolher */
  overflow-wrap: anywhere;
}

/* em grid, o mesmo problema aparece com 1fr */
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 18rem;
}
```

É aqui que a diferença entre `break-word` e `anywhere` aparece de verdade. Sem `min-width: 0`, o `anywhere` às vezes salva sozinho, porque reduz o min-content. O `break-word` não reduz, e o item continua largo.

## Como mostrar URLs sem sofrer

A melhor correção para link longo é não exibir o link. A própria WCAG, na técnica C33, diz que um texto de link legível é melhor para usabilidade e acessibilidade do que uma URL longa ([W3C, Technique C33](https://www.w3.org/WAI/WCAG22/Techniques/css/C33)). Algumas regras que seguimos:

- Escreva "acompanhe seu pedido" em vez de imprimir o endereço inteiro de rastreio.
- Se a URL precisa aparecer (documentação, página de contato), mostre só o domínio e o caminho curto, e deixe o endereço completo no link.
- Para e-mails e códigos que a pessoa precisa copiar, ofereça um botão de copiar e aplique `word-break: break-all` só naquele elemento.
- Em comentários e avaliações, assuma o pior: `overflow-wrap: anywhere` no contêiner do conteúdo do usuário, sempre.

E uma opinião firme: `overflow-x: hidden` no `body` não é correção. Ele esconde a rolagem, mas o texto continua cortado, e quem está no celular simplesmente perde a informação.

## Como o auditor avalia

A verificação **Palavras e links longos quebram linha** (`resp-long-words`) faz parte da categoria Responsividade, que tem peso 10 na nota geral. O auditor abre cada página em até 53 telas no modo completo: seis modelos de celular, de 320 a 430 pixels de largura, em retrato e paisagem, tablets, desktops, monitores verticais, TVs e cenários de zoom do navegador, do sistema e do aparelho. Um deles é justamente 1280 pixels com 400% de zoom.

Em cada tela, ele procura sequências com 25 ou mais caracteres sem espaço e verifica se o texto passa da borda do bloco onde está ou da tela. Texto dentro de `pre`, `code` e `textarea` é ignorado, porque ali a rolagem costuma ser intencional. Se o bloco já tem `overflow-wrap: anywhere` ou `break-word`, ou `word-break: break-all`, a palavra só conta como problema se ainda assim passar da tela, o que é exatamente o caso do item flexível sem `min-width: 0`. No relatório aparecem a palavra, se é um link e quantos caracteres tem.

A nota da verificação é a fração de combinações de tela e página em que nenhum caso foi encontrado. E a mesma palavra costuma pesar duas vezes: se ela cria rolagem lateral, falha também **Sem rolagem horizontal em nenhuma tela** (`resp-overflow`); se alguém escondeu a sobra com `overflow-x: hidden`, falha **Conteúdo não cortado nas laterais** (`resp-clipped`). Esconder troca uma reprovação por outra; quebrar a palavra resolve as duas.

## Fontes

- [overflow-wrap](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow-wrap), MDN Web Docs
- [word-break](https://developer.mozilla.org/en-US/docs/Web/CSS/word-break), MDN Web Docs
- [hyphens](https://developer.mozilla.org/en-US/docs/Web/CSS/hyphens), MDN Web Docs
- [The Word Break Opportunity element (wbr)](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/wbr), MDN Web Docs
- [min-width](https://developer.mozilla.org/en-US/docs/Web/CSS/min-width), MDN Web Docs
- [Understanding Success Criterion 1.4.10: Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), W3C
- [C33: Allowing for Reflow with Long URLs and Strings of Text](https://www.w3.org/WAI/WCAG22/Techniques/css/C33), W3C
