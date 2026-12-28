---
title: Por que o zoom quebra o seu layout e como testar antes do usuário
description: Zoom do navegador, escala do Windows, zoom de tela do celular e fonte ampliada encolhem o viewport em CSS. Veja a conta, o que quebra e como corrigir.
date: 2026-12-14
author: Equipe auditor
tags: [responsividade, acessibilidade, zoom]
---

O site foi aprovado em todas as larguras do DevTools. Aí chega um chamado: "no notebook da diretoria o menu cobre metade da tela e o texto do banner some". Ninguém mexeu no código. O que mudou foi o notebook: tela Full HD de 15 polegadas, com o Windows em 150% de escala, porque ninguém consegue ler nada em 100% numa tela desse tamanho.

Zoom é o teste de responsividade que quase ninguém faz e que mais aparece na vida real: escala do sistema por conforto, Ctrl + para ler um parágrafo, texto ampliado por baixa visão. Para o CSS, todas essas pessoas usam uma tela menor do que a que você testou.

## A conta que explica tudo

O navegador não desenha o layout em pixels físicos. Ele desenha em pixels CSS, e cada pixel CSS ocupa um número de pixels físicos que varia. Esse número é o `devicePixelRatio`. Segundo a [documentação da MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio), o zoom de página altera esse valor: quando a página é ampliada, o pixel CSS fica maior. O pinch-zoom (o gesto de pinça no celular) não altera, porque ele só aproxima a imagem sem mudar o tamanho do pixel CSS.

Se o pixel CSS cresce e a tela física continua do mesmo tamanho, cabem menos pixels CSS nela. Ou seja, o viewport encolhe. A regra é uma divisão:

```
largura em CSS = largura física / fator de zoom
1280 / 4,00 = 320     (notebook 1280 px com zoom de 400%)
1920 / 1,50 = 1280    (monitor Full HD com escala de 150%)
1080 / 1,50 = 720
```

O primeiro exemplo não é nosso: é o mesmo que a W3C usa para explicar o critério 1.4.10. A [página de entendimento do Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow) diz que 320 pixels CSS equivalem a uma janela de 1280 de largura com 400% de zoom, e que a altura de 256 pixels equivale a 1024 de altura com o mesmo zoom. A mesma página lembra que os 400% valem para cada dimensão, não para a área. Ou seja: seu layout de desktop, numa tela de desktop, pode ter que funcionar como um celular deitado.

## Os quatro tipos de zoom

- **Zoom do navegador (Ctrl +).** Aumenta tudo e encolhe o viewport. Em 200% num notebook 1366×768, você tem 683×384 pixels CSS. Os breakpoints de tablet e de celular passam a valer no desktop.
- **Escala do sistema ou do monitor.** No Windows é a opção de escala em Configurações. A [documentação da Microsoft](https://learn.microsoft.com/en-us/windows/win32/learnwin32/dpi-and-device-independent-pixels) descreve os valores padrão 100% (96 DPI), 125% (120 DPI) e 150% (144 DPI): em 144 DPI, uma unidade lógica ocupa 1,5 pixel físico. O navegador herda essa escala, e o resultado para a página é o mesmo do Ctrl +: o Full HD vira 1280×720 em CSS. E as duas coisas se somam. Escala de 150% mais zoom de 150% no navegador dá um fator de 2,25, e a mesma tela Full HD vira 853×480.
- **Zoom de tela do aparelho.** Celulares Android e iPhones têm uma opção de "tamanho da exibição" ou "zoom de tela" que aumenta ícones, menus e também as páginas. Um aparelho que mostrava 412 pixels CSS de largura pode passar a mostrar 358. Parece pouco, mas é a diferença entre um card que cabe e um que estoura.
- **Só o texto maior.** Aqui o viewport não muda: só a fonte cresce. É o ajuste de tamanho de fonte do navegador ou do sistema. O layout continua com a mesma largura, mas cada linha comporta menos palavras e cada caixa precisa de mais altura.

O critério 1.4.4 da WCAG pede justamente isso: que o texto possa ser ampliado até 200% sem perda de conteúdo ou de funcionalidade. A [página de entendimento do Resize Text](https://www.w3.org/WAI/WCAG21/Understanding/resize-text.html) diz que ampliar 200% significa até o dobro da largura e da altura, e trata como falha o texto, a imagem ou o controle que fica cortado, truncado ou encoberto nessa ampliação.

## O que costuma quebrar

**Cabeçalho fixo que come a tela.** Um cabeçalho fixo de 140 pixels é discreto num monitor de 1080 de altura. Com zoom de 200% num notebook 1366×768, ele ocupa 36% dos 384 pixels de altura. Some uma barra de cookies fixa no rodapé e sobra pouco para o conteúdo. A W3C tem uma técnica só para isso, a [C34](https://www.w3.org/WAI/WCAG22/Techniques/css/C34), que usa media queries de altura para tirar o `sticky` quando a tela fica baixa.

```css
.topo { position: static; }

@media (min-height: 500px) {
  .topo { position: sticky; top: 0; }
}
```

A lógica é invertida de propósito: o cabeçalho só gruda quando sobra altura, em vez de grudar sempre e desgrudar só nos casos que você lembrou de testar.

**Fonte em `vw` que não cresce.** Esse é sutil. Uma fonte de `1.6vw` é calculada a partir da largura do viewport. Quando a pessoa dá zoom, o viewport encolhe em pixels CSS, e a fonte encolhe na mesma proporção. Na tela, o texto fica exatamente do mesmo tamanho: o zoom não fez nada. A W3C documenta isso como a falha [F94](https://www.w3.org/WAI/WCAG21/Techniques/failures/F94), explicando que unidades de viewport não respondem ao zoom nem ao ajuste de tamanho do texto. A saída é misturar uma parte que cresce com o zoom:

```css
/* não cresce com zoom */
p { font-size: 1.6vw; }

/* a parte em rem cresce, a parte em vw dá a fluidez */
p { font-size: calc(1rem + 0.5vw); }
```

Num notebook de 1366, a segunda versão dá cerca de 23 pixels. Com zoom de 200%, a parte em `rem` dobra na tela e o texto fica uns 70% maior. Não é o dobro, mas responde ao pedido.

**Altura fixa que corta o texto.** Botões, cards e banners com `height: 48px` e `overflow: hidden` funcionam com o texto no tamanho original. Com a fonte em 200%, a segunda linha simplesmente desaparece. Troque `height` por `min-height` e deixe a caixa crescer. Se cortar for decisão de design, use `text-overflow: ellipsis` ou `line-clamp`, para que fique claro que há mais texto.

**Palavras e links longos.** Com menos largura, uma URL que cabia passa a estourar. Esse caso tem [um artigo próprio](/blog/palavras-e-links-longos).

## Como testar em dez minutos

1. No desktop, deixe a janela com 1280 de largura e aperte Ctrl + até 400%. Role a página inteira procurando rolagem lateral, texto cortado e cabeçalho cobrindo conteúdo.
2. No DevTools, simule 1280×720 e 853×480. É o Full HD com escala de 150%, sozinha e somada a 150% de zoom.
3. No celular, aumente o tamanho da exibição e o tamanho da fonte do sistema ao máximo e navegue pelo fluxo principal: cadastro, busca, checkout.

## Como o auditor avalia

A categoria **Responsividade** entra com peso 10 na nota geral. No modo completo, além das telas de celular, tablet, desktop e TV, ela roda 19 cenários de zoom em quatro grupos: zoom do navegador (125%, 150% e 200% em 1366×768, 400% em 1280×1024, e também em celular e tablet), escala do sistema (125% a 200% em Full HD, mais 150% de escala somada a 150% de zoom), zoom de tela do aparelho (115% e 130%) e fonte do sistema ampliada (130% a 200%).

Os três primeiros grupos são simulados como na conta acima: o viewport é dividido pelo fator e a densidade de pixels é multiplicada por ele. No grupo de fonte, o viewport fica igual e o auditor multiplica o tamanho da fonte de cada elemento da página.

Em cada cenário rodam as verificações das outras telas: rolagem horizontal, conteúdo cortado, palavras longas, texto escondido em caixas de altura fixa, imagens e elementos fixos. A verificação de elementos fixos falha quando cabeçalhos e barras fixas ou sticky cobrem mais de 35% da altura, que é exatamente o caso do cabeçalho de 140 pixels em 200% de zoom.

Uma verificação existe só por causa do zoom: **Fontes acompanham o zoom do navegador e do sistema** (`resp-font-zoom`). Nos cenários de zoom do navegador e de escala do sistema, ela compara o tamanho da fonte do texto corrido com o da mesma página sem zoom e calcula quanto o texto cresceu na tela. A regra é receber pelo menos metade do aumento pedido: com zoom de 200%, o texto precisa chegar a 150% do tamanho original. A fonte em `1.6vw` fica em 100% e falha. A versão com `calc(1rem + 0.5vw)` chega perto de 170% e passa.

A nota de cada verificação é a fração das combinações de tela e página em que ela passou, e o relatório lista o cenário, a página e o elemento culpado de cada falha, para você reproduzir.

## Fontes

- [Understanding Success Criterion 1.4.10: Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow), W3C
- [Understanding Success Criterion 1.4.4: Resize Text](https://www.w3.org/WAI/WCAG21/Understanding/resize-text.html), W3C
- [F94: Failure of Success Criterion 1.4.4 due to incorrect use of viewport units to resize text](https://www.w3.org/WAI/WCAG21/Techniques/failures/F94), W3C
- [C34: Using media queries to un-fixing sticky headers / footers](https://www.w3.org/WAI/WCAG22/Techniques/css/C34), W3C
- [Window: devicePixelRatio property](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio), MDN
- [DPI and device-independent pixels](https://learn.microsoft.com/en-us/windows/win32/learnwin32/dpi-and-device-independent-pixels), Microsoft
