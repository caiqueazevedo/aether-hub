import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_FIXTURES } from '../adsense/fixtures.js';

export const DEFAULT_CATEGORY_WEIGHTS = {
  seo: 12,
  security: 12,
  performance: 12,
  accessibility: 10,
  technical: 10,
  privacy: 8,
  mobile: 8,
  responsive: 10,
  images: 7,
  code: 7,
  usability: 7,
  text: 7
};

export const DEFAULT_CONFIG = {
  url: 'http://localhost:3000',
  start: null,
  crawl: {
    maxPages: 20,
    include: [],
    exclude: [],
    keepQuery: false,
    useSitemap: true
  },
  browser: {
    enabled: true,
    executablePath: null,
    headless: true
  },
  lighthouse: {
    enabled: true,
    pages: 3,
    formFactor: 'mobile'
  },
  responsive: {
    enabled: true,
    preset: 'full',
    classes: null,
    only: null,
    pages: 3,
    concurrency: 4,
    timeoutMs: 30000,
    settleMs: 400,
    longWordMin: 25,
    minFontPx: 12,
    screenshots: true
  },
  links: {
    checkExternal: true,
    maxExternal: 100,
    timeoutMs: 8000,
    concurrency: 8
  },
  ai: {
    enabled: 'auto',
    model: 'claude-opus-5-5',
    maxPages: 5
  },
  project: {
    dir: null,
    npmAudit: true
  },
  adsense: {
    enabled: false,
    phase: 1,
    publisherId: null,
    maxPages: 1000,
    maxSitemaps: 500,
    concurrency: 8,
    include: [],
    exclude: [],
    tools: [],
    guides: [],
    boilerplateShare: 0.5,
    searchConsole: null,
    searchConsoleServiceAccount: null,
    searchConsoleProperty: null,
    review: null,
    catalog: null,
    smoke: [],
    smokeTimeoutMs: 60000,
    policy: { extra: [], ignore: [] },
    ai: true
  },
  categories: null,
  weights: DEFAULT_CATEGORY_WEIGHTS,
  output: {
    dir: 'reports',
    formats: ['html', 'json']
  }
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function mergeDeep(base, override) {
  if (!isObject(override)) return override === undefined ? base : override;
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isObject(value) && isObject(base?.[key]) ? mergeDeep(base[key], value) : value;
  }
  return result;
}

export async function loadConfig(configPath, overrides = {}) {
  let fileConfig = {};
  let baseDir = process.cwd();
  if (configPath) {
    const absolute = path.resolve(configPath);
    fileConfig = JSON.parse(await readFile(absolute, 'utf8'));
    baseDir = path.dirname(absolute);
  }
  const config = mergeDeep(mergeDeep(DEFAULT_CONFIG, fileConfig), overrides);
  if (config.start?.cwd) config.start.cwd = path.resolve(baseDir, config.start.cwd);
  const chromePath = config.browser.executablePath || config.browser.chromePath;
  config.browser.executablePath = chromePath ? path.resolve(baseDir, chromePath) : null;
  if (config.project?.dir) config.project.dir = path.resolve(baseDir, config.project.dir);
  else if (config.start?.cwd) config.project.dir = config.start.cwd;
  const adsense = config.adsense;
  for (const key of ['searchConsole', 'searchConsoleServiceAccount', 'review', 'catalog']) if (typeof adsense[key] === 'string') adsense[key] = path.resolve(baseDir, adsense[key]);
  adsense.smoke = (adsense.smoke ?? []).map((item) => (item.file && !BUILTIN_FIXTURES.includes(item.file) ? { ...item, file: path.resolve(baseDir, item.file) } : item));
  adsense.phase = Number(adsense.phase) || 1;
  config.output.dir = path.resolve(configPath ? baseDir : process.cwd(), config.output.dir);
  config.url = new URL(config.url).href;
  return config;
}
