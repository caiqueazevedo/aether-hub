import { chromium, type Browser, type Page } from 'playwright-core';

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

/**
 * The moment every capture happens at, reference and implementation alike:
 * relative dates ("há 18 min") read the same on both sides and nothing ticks.
 */
export const CAPTURE_TIME = Date.parse('2026-01-15T12:00:00-03:00');
export const CAPTURE_TIME_TEXT = '2026-01-15 12:00 (-03:00)';
const SETTLE_MS = 1_000;

/**
 * Before the page loads: reduced motion (pulses, waves and countdowns off, as
 * a design should allow), the clock paused at CAPTURE_TIME, and whatever the
 * page should find in its localStorage (a prototype's route).
 */
export async function beforeCapture(page: Page, storage: Record<string, string> = {}): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: CAPTURE_TIME - 1_000 });
  await page.clock.pauseAt(CAPTURE_TIME);
  const writes = Object.entries(storage).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  if (writes.length) await page.addInitScript({ content: writes.join('\n') });
}

/** After it loaded: the timers due in the first second run, animations stop, the fonts are in. */
export async function settleCapture(page: Page): Promise<void> {
  await page.clock.runFor(SETTLE_MS);
  await page.addStyleTag({ content: STILL_CSS });
  await page.evaluate(FONTS_READY);
}
