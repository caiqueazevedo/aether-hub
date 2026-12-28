---
title: Core Web Vitals na prática: o que LCP, INP e CLS dizem sobre o seu site
description: O que cada métrica mede, quais valores são bons, por que o Lighthouse não mostra INP e como corrigir as causas mais comuns de lentidão.
date: 2026-12-14
author: Equipe auditor
tags: [velocidade, core-web-vitals, performance]
---

Você abre a página no celular. O título aparece, mas a foto principal demora a chegar. Quando ela finalmente carrega, o texto pula para baixo e o seu dedo, que ia tocar em "Ver planos", acerta um anúncio. Você toca de novo e nada acontece por meio segundo, porque o navegador ainda está ocupado rodando JavaScript.

Essa cena tem três problemas diferentes, e cada um tem um nome. As Core Web Vitals transformam essas frustrações em números que dá para medir. Vamos explicar cada uma, mostrar onde costuma estar a causa e como o auditor avalia a velocidade.

## As três métricas, sem rodeio

A [página de referência do web.dev](https://web.dev/articles/vitals) define três métricas, cada uma com uma meta de "bom":

- **LCP (Largest Contentful Paint)**: quanto tempo leva até o maior bloco visível da tela aparecer. Bom é até **2,5 segundos**.
- **INP (Interaction to Next Paint)**: quanto tempo a página demora para responder visualmente depois de um clique, toque ou tecla. Bom é até **200 milissegundos**.
- **CLS (Cumulative Layout Shift)**: o quanto o conteúdo se mexe sozinho enquanto você usa a página. Bom é até **0,1**.

Um detalhe que muita gente ignora: a meta vale para o **percentil 75** das visitas, separando celular e desktop. Ou seja, não basta o seu notebook ficar dentro da meta; três em cada quatro visitas reais precisam ficar.

O "maior bloco" do LCP pode ser uma imagem, um vídeo (pelo pôster ou primeiro quadro), um fundo com `url()` ou um bloco de texto, segundo o [artigo do web.dev sobre LCP](https://web.dev/articles/lcp), que classifica como ruim qualquer valor acima de 4 segundos. No INP contam cliques, toques e teclas; rolar a página, passar o mouse e dar zoom ficam de fora, e o valor final é praticamente a pior interação da visita, descartando casos extremos, como explica o [artigo sobre INP](https://web.dev/articles/inp). Já o CLS soma os deslocamentos em "rajadas" e fica com a pior delas; mudanças que acontecem logo depois de uma ação do usuário (até 500 ms) não contam, conforme o [artigo sobre CLS](https://web.dev/articles/cls).

## Laboratório e campo não são a mesma coisa

Aqui mora a maior confusão. Existem dois tipos de medição:

- **Dados de laboratório**: um robô carrega a página uma vez, num aparelho e numa rede simulados. É o que o Lighthouse faz. Serve para depurar e para pegar regressões antes do deploy.
- **Dados de campo**: números coletados de visitantes reais, com seus celulares, redes e caches. É o que aparece no relatório do Chrome (CrUX), no PageSpeed Insights e no Search Console.

O web.dev é direto ao dizer que a medição em laboratório não substitui a de campo. E tem uma consequência prática importante: **o Lighthouse não mede INP**. Ele carrega a página sem ninguém clicando, então não tem interação para cronometrar. No lugar, usa o **TBT (Total Blocking Time)** como aproximação, conforme a [página de referência das métricas](https://web.dev/articles/vitals).

O TBT soma, entre o primeiro conteúdo na tela e o momento em que a página fica interativa, a parte que passa de 50 ms de cada tarefa longa do JavaScript. Uma tarefa de 70 ms soma 20 ms, no exemplo da [documentação do Lighthouse](https://developer.chrome.com/docs/lighthouse/performance/lighthouse-total-blocking-time), que considera bom um TBT de até 200 ms no celular. Se o TBT cai, o INP de campo tende a cair junto, mas não é garantido.

Por que um site pode ir bem no Lighthouse e mal no campo (ou o contrário)? O [web.dev lista os motivos](https://web.dev/articles/lab-and-field-data-differences): o teste roda com cache vazio, num lugar só, num aparelho só; o campo reúne 28 dias de visitas; e o elemento de LCP que o robô vê pode não ser o mesmo que o usuário logado vê. Nossa opinião: use o laboratório para achar e corrigir, e o campo para decidir o que priorizar.

## LCP: quase sempre é a imagem de destaque

Na maioria dos sites que auditamos, o LCP é a foto do banner ou do produto. O [guia de otimização de LCP](https://web.dev/articles/optimize-lcp) divide o tempo em quatro partes: resposta do servidor, atraso até o navegador começar a baixar o recurso, download e renderização. O erro mais comum está na segunda parte: a imagem só é descoberta tarde.

O que resolve na prática:

1. Coloque a imagem principal no HTML, como `img`, e não como fundo em CSS nem injetada por JavaScript.
2. Marque essa imagem com `fetchpriority="high"`. Só ela, ou no máximo duas.
3. Nunca use `loading="lazy"` na imagem de destaque. O guia é taxativo nesse ponto.
4. Sirva a imagem no tamanho em que ela aparece; 3000 px num espaço de 400 px é download jogado fora.

```html
<img src="/img/banner-800.webp" width="800" height="450"
     alt="Equipe testando o site no celular" fetchpriority="high">
```

## CLS: reserve o espaço antes de o conteúdo chegar

O deslocamento acontece quando algo aparece sem que a página soubesse o tamanho dele. O [guia de CLS](https://web.dev/articles/optimize-cls) aponta os suspeitos de sempre: imagens sem dimensões, anúncios e iframes, conteúdo inserido depois e fontes web.

- Sempre declare `width` e `height` nas imagens e vídeos. O navegador calcula a proporção e reserva a altura antes do download. Com CSS responsivo (`max-width: 100%; height: auto`), a imagem continua se adaptando à tela.
- Para anúncios e embeds, reserve a área com `min-height` ou `aspect-ratio`.
- Banners de cookies e avisos devem ficar sobrepostos, não empurrar o conteúdo.
- Nas fontes, `font-display: optional` evita a troca tardia; ajustar a fonte reserva com `size-adjust` reduz o pulo quando a troca acontece.
- Anime com `transform`, não com `top` ou `left`.

```css
.anuncio-topo { min-height: 250px; }
.video-embed { aspect-ratio: 16 / 9; width: 100%; }
```

## INP e TBT: o problema é a fila do JavaScript

O navegador tem uma linha principal que faz uma coisa de cada vez. Se um script ocupa essa linha por 300 ms, o clique do usuário espera na fila. O [guia de tarefas longas](https://web.dev/articles/optimize-long-tasks) chama de tarefa longa qualquer uma acima de 50 ms e recomenda quebrar o trabalho em pedaços, devolvendo o controle ao navegador entre eles:

```js
async function processar(itens) {
  for (const item of itens) {
    trabalhar(item);
    if (globalThis.scheduler?.yield) await scheduler.yield();
    else await new Promise((r) => setTimeout(r, 0));
  }
}
```

Antes de otimizar código, vale a pergunta mais barata: esse script precisa estar aqui? Widgets de chat, testes A/B e pixels de terceiros costumam pesar mais que o seu próprio código.

## Como o auditor avalia

A categoria **Velocidade** (id `performance`) tem peso 12 na nota geral, o mesmo de SEO e Segurança, entre os maiores da ferramenta. Ela junta duas famílias de verificações.

**Com navegador disponível**, o auditor roda o Lighthouse, por padrão em modo celular e nas três primeiras páginas encontradas. Daí saem:

- a nota de performance do próprio Lighthouse (peso 8);
- LCP (peso 4), CLS (peso 3), TBT (peso 3), FCP (peso 2) e Speed Index (peso 1), cada um com nota cheia até o limite de "bom" e zero a partir do limite de "ruim", caindo em linha reta entre os dois. Para LCP usamos 2,5 s e 4 s; para CLS, 0,1 e 0,25; para TBT, 200 ms e 600 ms;
- itens do Lighthouse que falharam, como recursos que bloqueiam a renderização, JavaScript não usado ou falta de prioridade na imagem de LCP (peso 1 cada).

**Sempre**, com ou sem navegador, entram o tempo de resposta do servidor (TTFB), o peso da página, o número de requisições, compressão gzip/brotli, cache dos arquivos estáticos e scripts sem `async` ou `defer`.

Duas ressalvas honestas. Primeiro, o auditor **não mede INP**: são dados de laboratório, e a responsividade aparece pelo TBT. Segundo, se não houver navegador, as métricas do Lighthouse ficam de fora e o relatório avisa; a nota de Velocidade passa a refletir só as verificações de rede e HTML. Para dados de campo, complemente com o Search Console ou o PageSpeed Insights.

Se você quer subir a nota rápido, a ordem que recomendamos é: imagem de destaque com dimensões e prioridade, scripts de terceiros revisados, cache e compressão no servidor.

## Fontes

- [Web Vitals](https://web.dev/articles/vitals), web.dev
- [Largest Contentful Paint (LCP)](https://web.dev/articles/lcp), web.dev
- [Interaction to Next Paint (INP)](https://web.dev/articles/inp), web.dev
- [Cumulative Layout Shift (CLS)](https://web.dev/articles/cls), web.dev
- [Optimize Largest Contentful Paint](https://web.dev/articles/optimize-lcp), web.dev
- [Optimize Cumulative Layout Shift](https://web.dev/articles/optimize-cls), web.dev
- [Optimize long tasks](https://web.dev/articles/optimize-long-tasks), web.dev
- [Why lab and field data can be different](https://web.dev/articles/lab-and-field-data-differences), web.dev
- [Total Blocking Time](https://developer.chrome.com/docs/lighthouse/performance/lighthouse-total-blocking-time), Chrome for Developers
