import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { browserCandidates, systemChromePaths } from '../src/crawl/chrome.js';
import { loadConfig } from '../src/core/config.js';

const config = (executablePath = null) => ({ browser: { executablePath } });

test('an explicit Chrome path is the only candidate', () => {
  const candidates = browserCandidates(config('/opt/chrome'), { env: { CHROME_PATH: '/other' }, exists: () => true });
  assert.deepEqual(candidates, [{ source: 'config', executablePath: '/opt/chrome' }]);
});

test('falls back from CHROME_PATH to Playwright to installed Chrome', () => {
  const env = { CHROME_PATH: 'D:\\chrome.exe', PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  const installed = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const candidates = browserCandidates(config(), { platform: 'win32', env, exists: (file) => file === installed });
  assert.deepEqual(candidates.map((candidate) => candidate.source), ['CHROME_PATH', 'playwright', 'system']);
  assert.equal(candidates[2].executablePath, installed);
});

test('lists the usual install paths per platform', () => {
  assert.ok(systemChromePaths('win32', { PROGRAMFILES: 'C:\\Program Files' }).includes('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'));
  assert.ok(systemChromePaths('darwin', {}).includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  assert.ok(systemChromePaths('linux', {}).includes('/usr/bin/google-chrome'));
});

test('config accepts chromePath as an alias of executablePath', async () => {
  const loaded = await loadConfig(null, { browser: { chromePath: '/opt/chrome/chrome' } });
  assert.equal(loaded.browser.executablePath, path.resolve('/opt/chrome/chrome'));
});
