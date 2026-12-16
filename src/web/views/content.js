import { escapeHtml, formatDate, layout } from '../ui.js';
import { AUDITS } from '../../audits/index.js';
import { DEFAULT_CATEGORY_WEIGHTS, DEFAULT_CONFIG } from '../../core/config.js';
import { CRITERIA } from '../../adsense/criteria.js';
import { PROVISIONAL_CAP } from '../../adsense/verdict.js';
import { IMPACT, EFFORT } from '../../core/check.js';
import { RESPONSIVE_CHECKS } from '../../responsive/analyze.js';
import { buildScenarios } from '../../responsive/scenarios.js';
import { IMPACT_LABEL, EFFORT_LABEL } from '../ui.js';

export function blogIndexPage(posts) {
  const items = posts.map((post) => `<article class="panel">
  <h2><a href="/blog/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></h2>
  <p class="muted">${formatDate(post.date)} · ${post.minutes} min de leitura${post.tags.length ? ` · ${post.tags.map(escapeHtml).join(', ')}` : ''}</p>
  <p>${escapeHtml(post.description)}</p>
</article>`).join('');
  const body = `<h1>Blog</h1><p class="muted">O que avaliamos, por que importa e como corrigir.</p>${items || '<p>Nenhum artigo ainda.</p>'}`;
  return layout({ title: 'Blog', body, current: '/blog', description: 'Artigos sobre qualidade de sites: responsividade, acessibilidade, velocidade, SEO e segurança.' });
}

export function postPage(post, posts) {
  const others = posts.filter((item) => item.slug !== post.slug).slice(0, 3);
  const body = `<p><a href="/blog">← Blog</a></p>
<article>
<h1>${escapeHtml(post.title)}</h1>
<p class="muted">${escapeHtml(post.author)} · ${formatDate(post.date)} · ${post.minutes} min de leitura</p>
${post.html}
</article>
${others.length ? `<section class="panel"><h2>Leia também</h2><ul>${others.map((item) => `<li><a href="/blog/${encodeURIComponent(item.slug)}">${escapeHtml(item.title)}</a></li>`).join('')}</ul></section>` : ''}`;
  return layout({ title: post.title, body, current: '/blog', description: post.description });
}

const CATEGORY_NOTES = {
  seo: ['Sobe: título e description únicos e no tamanho certo, um H1 por página, hierarquia de títulos, canonical, idioma, Open Graph e dados estruturados válidos.', 'Desce: páginas sem título ou com títulos repetidos, noindex por engano, JSON-LD inválido.'],
  security: ['Sobe: HTTPS, cabeçalhos CSP, HSTS, X-Frame-Options/frame-ancestors e nosniff, cookies Secure/HttpOnly/SameSite.', 'Desce: senha enviada por GET, conteúdo misto, arquivos expostos (.env, .git), source maps públicos, CORS aberto.'],
  performance: ['Sobe: LCP, CLS e TBT dentro da faixa boa, HTML compactado, cache em arquivos estáticos, poucos scripts bloqueantes.', 'Desce: imagens e scripts pesados, servidor lento (TTFB), muitas requisições. Sem navegador as métricas do Lighthouse ficam fora da conta.'],
  accessibility: ['Sobe: nenhuma violação das regras WCAG do axe-core e boa nota de acessibilidade do Lighthouse.', 'Desce: cada regra violada, pesando mais as de impacto crítico e sério (contraste, rótulos, nomes acessíveis).'],
  technical: ['Sobe: robots.txt e sitemap válidos, páginas respondendo 200, poucos redirects, 404 de verdade para página inexistente, charset declarado.', 'Desce: links quebrados, cadeias de redirect, soft 404, hreflang inconsistente.'],
  privacy: ['Sobe: aviso de consentimento, nenhum rastreador antes do aceite, política de privacidade acessível.', 'Desce: rastreadores e cookies de terceiros carregados antes do consentimento, muitos domínios de terceiros.'],
  mobile: ['Sobe: meta viewport com width=device-width, zoom liberado, áreas de toque de 24px ou mais, fonte de 12px ou mais.', 'Desce: rolagem lateral no celular, botões pequenos e juntos, user-scalable=no.'],
  responsive: ['Sobe: nenhuma rolagem lateral ou conteúdo cortado em todas as telas, textos que quebram linha, fontes que crescem com o zoom, imagens proporcionais e nítidas.', 'Desce: cada tela e página em que algo estoura, corta, encolhe ou fica coberto. A nota de cada verificação é a fração de combinações tela × página que passaram.'],
  images: ['Sobe: alt em todas as imagens, formatos modernos, peso baixo, width/height declarados, lazy loading abaixo da dobra.', 'Desce: imagens quebradas, muito pesadas ou bem maiores que o tamanho exibido.'],
  code: ['Sobe: console sem erros nem avisos, nenhuma requisição falhando, dependências sem vulnerabilidades conhecidas.', 'Desce: erros de JavaScript, recursos 404, pacotes vulneráveis no npm audit.'],
  usability: ['Sobe: navegação clara, chamada para ação visível, textos de link descritivos, página 404 útil, favicon, formulários curtos.', 'Desce: links "clique aqui", 404 sem saída, formulários longos e os pontos levantados pela revisão por IA (quando disponível).'],
  text: ['Sobe: conteúdo com substância, frases curtas, boa legibilidade, sem texto provisório ou duplicado.', 'Desce: páginas rasas, lorem ipsum, textos repetidos entre páginas e os pontos levantados pela revisão por IA (quando disponível).']
};

export function aboutPage() {
  const totalWeight = Object.values(DEFAULT_CATEGORY_WEIGHTS).reduce((sum, value) => sum + value, 0);
  const weightRows = AUDITS.map((audit) => {
    const weight = DEFAULT_CATEGORY_WEIGHTS[audit.id] ?? 0;
    return `<tr><td>${escapeHtml(audit.name)}</td><td class="num">${weight}</td><td class="num">${(Math.round((weight / totalWeight) * 1000) / 10).toLocaleString('pt-BR')}%</td></tr>`;
  }).join('');
  const notes = AUDITS.map((audit) => `<li><strong>${escapeHtml(audit.name)}.</strong> ${(CATEGORY_NOTES[audit.id] ?? []).map(escapeHtml).join(' ')}</li>`).join('');
  const responsiveTotal = RESPONSIVE_CHECKS.reduce((sum, item) => sum + item.weight, 0);
  const responsiveRows = RESPONSIVE_CHECKS.map((item) => `<tr><td>${escapeHtml(item.title)}</td><td class="num">${item.weight}</td><td class="num">${Math.round((item.weight / responsiveTotal) * 100)}%</td><td>${IMPACT_LABEL[item.impact]}</td></tr>`).join('');
  const full = buildScenarios({ preset: 'full' }).filter((item) => !item.supportOnly);
  const quick = buildScenarios({ preset: 'quick' }).filter((item) => !item.supportOnly);
  const count = (deviceClass) => full.filter((item) => item.deviceClass === deviceClass).length;
  const ADSENSE_ROWS = CRITERIA.map((criterion, index) => `<tr><td>${index + 1}. ${escapeHtml(criterion.name)}</td><td class="num">${criterion.weight}</td></tr>`).join('');
  const ADSENSE_CAP = PROVISIONAL_CAP;
  const ADSENSE_MAX = DEFAULT_CONFIG.adsense.maxPages.toLocaleString('pt-BR');
  const body = `<article>
<h1>Sobre as notas</h1>
<p>O auditor abre o site como um visitante, mede o que dá para medir e transforma cada medida numa nota de 0 a 100. Esta página explica a conta inteira, para você saber de onde veio cada ponto e o que fazer para ganhar os que faltaram.</p>

<h2 id="verificacao">1. A nota de cada verificação</h2>
<p>Cada categoria é formada por verificações (por exemplo, "Meta viewport responsivo" ou "Sem rolagem horizontal em nenhuma tela"). Cada verificação recebe uma nota entre 0 e 1 de uma destas formas:</p>
<ul>
<li><strong>Proporção:</strong> a fração de páginas, imagens ou combinações que passaram. Se 3 de 4 páginas têm description, a nota é 0,75.</li>
<li><strong>Faixa:</strong> para métricas como LCP ou peso da página há um valor bom e um ruim. Até o bom a nota é 1, a partir do ruim é 0 e no meio cai em linha reta.</li>
<li><strong>Penalidade:</strong> alguns problemas descontam mais rápido que a proporção, como texto pequeno no celular, em que poucos blocos já derrubam bastante a nota.</li>
<li><strong>Ferramenta externa:</strong> notas do Lighthouse e resultados do axe-core entram convertidos para 0 a 1.</li>
</ul>
<p>Uma verificação que não pôde ser feita (sem navegador, sem chave de IA, recurso desligado) aparece como "não avaliado" e <strong>sai da conta</strong>: ela não ajuda nem atrapalha a nota.</p>

<h2 id="categoria">2. A nota da categoria</h2>
<p>Cada verificação tem um peso. A nota da categoria é a média ponderada das verificações avaliadas, vezes 100, arredondada:</p>
<pre>nota da categoria = 100 × Σ(peso × nota) ÷ Σ(peso)</pre>
<p>Exemplo: A tem peso 5 e nota 1; B tem peso 3 e nota 0,5; C tem peso 2 mas não foi avaliada. A conta fica 100 × (5 × 1 + 3 × 0,5) ÷ (5 + 3) = 81,25, ou seja, <strong>81</strong>. B fez a categoria perder 100 × 3 × (1 − 0,5) ÷ 8 = 18,75 pontos. É esse número que aparece em "O que faltou para 100" na tela de cada categoria.</p>

<h2 id="geral">3. A nota geral</h2>
<p>A nota geral é a média das categorias ponderada pelos pesos abaixo (que podem ser trocados em <code>weights</code> no arquivo de configuração). Categorias não avaliadas saem da conta e o peso delas se divide entre as outras.</p>
<div class="table-wrap"><table><thead><tr><th>Categoria</th><th class="num">Peso</th><th class="num">Parte da nota geral</th></tr></thead><tbody>${weightRows}</tbody></table></div>
<p>Na tela do relatório, "O que faltou para 100" mostra quanto cada categoria deixou de somar: (100 − nota da categoria) × parte da nota geral.</p>

<h2 id="conceito">4. Conceitos</h2>
<ul><li><strong>A:</strong> 90 a 100</li><li><strong>B:</strong> 75 a 89</li><li><strong>C:</strong> 60 a 74</li><li><strong>D:</strong> 40 a 59</li><li><strong>E:</strong> abaixo de 40</li></ul>

<h2 id="prioridade">5. O que fazer primeiro</h2>
<p>Cada verificação que não tirou nota máxima vira uma melhoria. A lista é ordenada por:</p>
<pre>prioridade = ganho na nota geral × impacto ÷ esforço</pre>
<p>O ganho é quanto a nota geral subiria se a verificação passasse. O impacto vale ${Object.entries(IMPACT).map(([key, value]) => `${IMPACT_LABEL[key].toLowerCase()} ${value}`).join(', ')}; o esforço vale ${Object.entries(EFFORT).map(([key, value]) => `${EFFORT_LABEL[key].toLowerCase()} ${value}`).join(', ')}. Assim, um ajuste fácil que tira um problema crítico vem antes de uma reforma grande que rende o mesmo ganho.</p>

<h2 id="responsividade">6. Como a responsividade é medida</h2>
<p>O auditor abre as primeiras páginas do site em ${full.length} telas simuladas: ${count('mobile')} de celular, ${count('tablet')} de tablet, ${count('desktop')} de desktop e ${count('tv')} de TV, em retrato e paisagem, mais ${count('zoom')} cenários de zoom. O modo "principais" usa ${quick.length} delas.</p>
<ul>
<li><strong>Zoom do navegador e escala do sistema:</strong> a tela em CSS encolhe na mesma proporção do zoom e a densidade de pixels sobe. Um monitor de 1280 px com zoom de 400% vira uma tela de 320 px; um Full HD com escala de 150% no Windows vira 1280 × 720.</li>
<li><strong>Zoom de tela do aparelho:</strong> o celular passa a se apresentar mais estreito ao site, como faz a opção de tamanho de exibição do Android ou o zoom de tela do iPhone.</li>
<li><strong>Tamanho de fonte do sistema:</strong> o texto de todos os elementos é ampliado (130%, 150% e 200%) sem mudar a largura da tela.</li>
</ul>
<p>Em cada tela e página são medidos rolagem lateral, elementos que passam da borda, palavras e links que não quebram linha, tamanho e crescimento das fontes, texto escondido em caixas de altura fixa, imagens que estouram, distorcem ou ficam borradas e barras fixas que cobrem a tela. A nota de cada verificação é a fração de combinações tela × página que passaram.</p>
<div class="table-wrap"><table><thead><tr><th>Verificação</th><th class="num">Peso</th><th class="num">Parte da categoria</th><th>Impacto</th></tr></thead><tbody>${responsiveRows}</tbody></table></div>

<h2 id="sobe-desce">7. O que sobe e o que desce cada categoria</h2>
<ul>${notes}</ul>

<h2 id="adsense">8. Prontidão para o AdSense</h2>
<p>Com <code>--adsense</code> (ou a caixa "Prontidão para o AdSense" no formulário), o auditor faz uma avaliação separada, que não entra na nota geral. Ela lê <strong>todo o inventário</strong>: todos os sitemaps listados no robots.txt e nos índices, mais as páginas achadas por links, até ${ADSENSE_MAX} URLs (sem o limite de páginas da auditoria normal, para não esconder páginas do arena ou em inglês).</p>
<h3>Bloqueios duros (vetos)</h3>
<p>Não têm peso. Qualquer um reprova o site, seja qual for a nota:</p>
<ul>
<li><strong>Propriedade:</strong> a meta <code>google-adsense-account</code> ou o código do AdSense com o mesmo <code>ca-pub</code> em todas as URLs do inventário.</li>
<li><strong>Política do programa:</strong> veta só com evidência de lista (termo proibido no endereço, título, H1 ou descrição). Termo só no corpo do texto e suspeita da IA vão para revisão humana.</li>
<li><strong>Conteúdo copiado ou raspado e páginas enganosas:</strong> o auditor não prova isso sozinho. Saem como "não medido, revisão humana" e só viram veto quando alguém confirma.</li>
<li><strong>Ferramenta que não funciona no smoke test:</strong> só a partir da Fase 3. Nas Fases 1 e 2 sai como não medido.</li>
<li><strong>Política de privacidade:</strong> em falta ou sem citar os cookies de anúncios do Google. Sobre, Contato e Termos não vetam: descontam no critério 4.</li>
</ul>
<h3>Nota ponderada</h3>
<div class="table-wrap"><table><thead><tr><th>Critério</th><th class="num">Peso</th></tr></thead><tbody>${ADSENSE_ROWS}</tbody></table></div>
<p>Cada critério é a média ponderada das suas verificações, como nas categorias. A nota é a média dos critérios ponderada pelos pesos acima. Critério sem dados (por exemplo, sem export do Search Console) sai da conta, o peso vai para os outros e a nota fica <strong>provisória, com teto de ${ADSENSE_CAP}</strong>. O mesmo vale para o smoke test nas Fases 1 e 2. Não há teto extra além desse.</p>
<h3>Veredito</h3>
<ul><li><strong>Abaixo de 60:</strong> não reenviar.</li><li><strong>60 a 74:</strong> corrigir primeiro.</li><li><strong>75 a 84:</strong> reenvio condicional, sem bloqueios duros.</li><li><strong>85 ou mais:</strong> pronto para reenviar.</li></ul>
<p>Os itens pendentes de revisão humana aparecem numa lista à parte, para uma nota alta não ser lida como "limpo" enquanto a revisão não fechar. A decisão vai num JSON com o código de cada item e <code>"confirmed"</code> ou <code>"cleared"</code>, passado com <code>--adsense-review</code>.</p>
<p>Alertas que não vetam: <code>ads.txt</code> sem o seu <code>pub-id</code>, robots.txt bloqueando os robôs do Google, ausência de plataforma de consentimento (CMP) para Europa e Reino Unido, páginas com noindex no sitemap e inventário cortado.</p>

<h2 id="limites">9. Limites</h2>
<ul>
<li>A nota mede o que a ferramenta consegue observar de fora. Ela não substitui teste com pessoas nem uma auditoria de segurança completa.</li>
<li>Sem navegador, o auditor roda em modo estático: Velocidade, Acessibilidade, Responsividade e parte de Mobile e Código ficam sem as medidas que dependem de JavaScript e layout.</li>
<li>Sem chave de IA, Texto e Usabilidade usam só heurísticas.</li>
<li>A avaliação AdSense mede sinais públicos do site. A decisão é do Google, que olha também a conta, o histórico e o tráfego, e o auditor não vê o painel do AdSense.</li>
<li>A responsividade simula telas e zoom no Chromium. Diferenças próprias do Safari ou do navegador de uma TV específica não aparecem.</li>
</ul>
</article>`;
  return layout({ title: 'Sobre as notas', body, current: '/sobre', description: 'Como o auditor calcula as notas de 0 a 100 e o que sobe ou desce cada uma.' });
}
