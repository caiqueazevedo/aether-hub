import { chromium, type Browser } from 'playwright-core';

/**
 * A headless browser from what is already installed — Windows ships Edge,
 * Chrome is the fallback — so nothing is downloaded. The design references
 * and the implementation are drawn by the same engine.
 */
export async function launchBrowser(channel?: string): Promise<Browser> {
  const channels = channel ? [channel, ...['msedge', 'chrome'].filter((c) => c !== channel)] : ['msedge', 'chrome'];
  let last: unknown;
  for (const c of channels) {
    try {
      return await chromium.launch({ channel: c, headless: true });
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`nenhum navegador instalado (${channels.join(', ')}): ${String((last as Error)?.message ?? last).split('\n')[0]}`);
}

export async function browserAvailable(channel?: string): Promise<boolean> {
  try {
    await (await launchBrowser(channel)).close();
    return true;
  } catch {
    return false;
  }
}

/** Stops what a screenshot would catch mid-way: animations, transitions, the caret. */
export const STILL_CSS = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }';

// Code that runs inside the page goes as a string: this is a Node project and
// has no DOM types. The browser tests cover it.
export const FONTS_READY = 'document.fonts.ready.then(() => true)';
