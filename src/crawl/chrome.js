import { existsSync } from 'node:fs';
import path from 'node:path';

export function systemChromePaths(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    return [
      ...roots.map((root) => path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...roots.map((root) => path.win32.join(root, 'Chromium', 'Application', 'chrome.exe')),
      ...roots.map((root) => path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    ];
  }
  if (platform === 'darwin') {
    const apps = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    return [...apps.map((app) => `/Applications/${app}`), ...(env.HOME ? apps.map((app) => path.posix.join(env.HOME, 'Applications', app)) : [])];
  }
  return ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']
    .flatMap((name) => ['/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome'].map((dir) => path.posix.join(dir, name)));
}

export function browserCandidates(config, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (config.browser.executablePath) return [{ source: 'config', executablePath: config.browser.executablePath }];
  const candidates = [];
  if (env.CHROME_PATH) candidates.push({ source: 'CHROME_PATH', executablePath: env.CHROME_PATH });
  candidates.push({ source: 'playwright', executablePath: null });
  for (const file of systemChromePaths(platform, env)) {
    if (exists(file) && !candidates.some((candidate) => candidate.executablePath === file)) candidates.push({ source: 'system', executablePath: file });
  }
  return candidates;
}

export function describeCandidate(candidate) {
  return candidate.executablePath ?? 'Chromium do Playwright';
}
