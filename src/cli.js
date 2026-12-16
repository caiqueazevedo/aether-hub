#!/usr/bin/env node
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './core/config.js';
import { runAudit } from './run.js';
import { writeHtmlReport } from './report/html.js';
import { writeJsonReport } from './report/json.js';
import { AUDITS } from './audits/index.js';

const program = new Command();

program
  .name('auditor')
  .description('Audita um site e dá nota de 0 a 100 por categoria, com melhorias priorizadas.')
  .argument('[url]', 'URL do site (padrão: a do arquivo de configuração ou http://localhost:3000)')
  .option('-c, --config <file>', 'arquivo de configuração JSON (padrão: site-audit.config.json, se existir)')
  .option('-s, --start <command>', 'comando para subir o site quando ele estiver fora do ar')
  .option('--cwd <dir>', 'pasta onde rodar o comando de start')
  .option('-p, --max-pages <n>', 'máximo de páginas a navegar', (value) => Number.parseInt(value, 10))
  .option('--only <ids>', `categorias separadas por vírgula (${AUDITS.map((audit) => audit.id).join(', ')})`)
  .option('-o, --out <dir>', 'pasta dos relatórios')
  .option('--chrome-path <file>', 'executável do Chrome/Chromium a usar (padrão: CHROME_PATH, o Chromium do Playwright e depois o Chrome instalado)')
  .option('-r, --responsive <preset>', 'telas da responsividade: full (todas), quick (principais) ou off')
  .option('--no-browser', 'não usar navegador (modo estático)')
  .option('--no-lighthouse', 'não rodar o Lighthouse')
  .option('--no-ai', 'não usar IA em Texto e Usabilidade')
  .option('--no-external-links', 'não verificar links externos')
  .option('--adsense', 'avalia também a prontidão para o Google AdSense (vetos, 9 critérios e veredito)')
  .option('--adsense-phase <n>', 'fase da avaliação AdSense (1 a 3; o smoke test só entra na 3)', (value) => Number.parseInt(value, 10))
  .option('--publisher-id <id>', 'ca-pub esperado na verificação do AdSense')
  .option('--search-console <file>', 'export do Search Console (CSV, JSON ou pasta com os CSVs) para o critério de procura')
  .option('--adsense-review <file>', 'JSON com as decisões da revisão humana (confirmed/cleared)')
  .option('--min-score <n>', 'sai com código 1 se a nota geral ficar abaixo deste valor', (value) => Number.parseFloat(value))
  .option('-q, --quiet', 'menos mensagens')
  .action(async (url, options) => {
    const configPath = options.config ?? (existsSync('site-audit.config.json') ? 'site-audit.config.json' : null);
    const overrides = {};
    if (url) overrides.url = url;
    if (options.start) overrides.start = { command: options.start, cwd: options.cwd ?? process.cwd() };
    else if (options.cwd) overrides.start = { cwd: options.cwd };
    if (options.maxPages) overrides.crawl = { maxPages: options.maxPages };
    if (options.only) overrides.categories = options.only.split(',').map((id) => id.trim()).filter(Boolean);
    if (options.out) overrides.output = { dir: path.resolve(options.out) };
    if (options.chromePath) overrides.browser = { executablePath: path.resolve(options.chromePath) };
    if (options.responsive) overrides.responsive = options.responsive === 'off' ? { enabled: false } : { preset: options.responsive };
    if (options.browser === false) overrides.browser = { ...overrides.browser, enabled: false };
    if (options.lighthouse === false) overrides.lighthouse = { enabled: false };
    if (options.ai === false) overrides.ai = { enabled: false };
    if (options.externalLinks === false) overrides.links = { checkExternal: false };
    const adsense = {};
    if (options.adsense) adsense.enabled = true;
    if (options.adsensePhase) adsense.phase = options.adsensePhase;
    if (options.publisherId) adsense.publisherId = options.publisherId;
    if (options.searchConsole) adsense.searchConsole = path.resolve(options.searchConsole);
    if (options.adsenseReview) adsense.review = path.resolve(options.adsenseReview);
    if (Object.keys(adsense).length) overrides.adsense = { ...adsense, enabled: true };

    const log = options.quiet ? () => {} : (message) => console.log(message);
    try {
      const config = await loadConfig(configPath, overrides);
      const report = await runAudit(config, { log });
      const files = [];
      if (config.output.formats.includes('json')) files.push(await writeJsonReport(report));
      if (config.output.formats.includes('html')) files.push(await writeHtmlReport(report));
      printSummary(report, files);
      if (Number.isFinite(options.minScore) && (report.overall.score ?? 0) < options.minScore) process.exitCode = 1;
    } catch (error) {
      console.error(`\nErro: ${error.message}`);
      process.exitCode = 2;
    }
  });

program
  .command('serve')
  .description('abre a interface local para rodar auditorias e ver os relatórios, o blog e a página Sobre')
  .option('--port <n>', 'porta', (value) => Number.parseInt(value, 10), 4400)
  .option('--reports <dir>', 'pasta dos relatórios', 'reports')
  .action(async (options) => {
    const { startWebServer } = await import('./web/server.js');
    try {
      await startWebServer({ reportsDir: path.resolve(options.reports), port: options.port });
      console.log(`Interface do auditor em http://localhost:${options.port}`);
      console.log(`Relatórios em ${path.resolve(options.reports)}. Ctrl+C para sair.`);
    } catch (error) {
      console.error(`Erro ao abrir a interface: ${error.message}`);
      process.exitCode = 2;
    }
  });

function printSummary(report, files) {
  const pad = Math.max(...report.categories.map((category) => category.name.length));
  console.log(`\nNota geral: ${report.overall.score ?? '–'}/100 (${report.overall.grade})\n`);
  for (const category of report.categories) {
    const score = category.score === null ? '  –' : String(Math.round(category.score)).padStart(3);
    console.log(`  ${category.name.padEnd(pad)}  ${score}`);
  }
  if (report.improvements.length) {
    console.log('\nPrincipais melhorias:');
    report.improvements.slice(0, 5).forEach((item, index) => console.log(`  ${index + 1}. [${item.categoryName}] ${item.title} (+${item.overallGain.toFixed(1)})`));
  }
  if (report.adsense) {
    const { verdict, vetoes, review } = report.adsense;
    console.log(`\nAdSense: ${verdict.score ?? '–'}/100${verdict.provisional ? ' (provisória, teto 84)' : ''}: ${verdict.label}`);
    for (const veto of vetoes.filter((item) => item.status !== 'pass')) console.log(`  ${veto.status === 'fail' ? 'VETO' : veto.status === 'review' ? 'Revisão humana' : 'Não medido'}: ${veto.title}`);
    if (review.pending.length) console.log(`  ${review.pending.length} item(ns) aguardando revisão humana.`);
  }
  console.log(`\nRelatórios:\n${files.map((file) => `  ${file}`).join('\n')}`);
}

program.parseAsync();
