import { useCallback, useEffect, useRef, useState } from 'react';

const KEY = 'ah-notification-sound-v1';
const COOLDOWN_MS = 3000;
function storedSound() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** A short, low-volume sine bell. Initialize/resume audio only from a user gesture. */
export function useNoticeSound() {
  const [enabled, setEnabled] = useState(storedSound);
  const [unavailable, setUnavailable] = useState(false);
  const ctx = useRef<AudioContext | null>(null);
  const last = useRef(-Infinity);
  const unlock = useCallback(async () => {
    try {
      const audio = ctx.current ??= new AudioContext();
      if (audio.state !== 'running') await audio.resume();
      setUnavailable(audio.state !== 'running');
      return audio.state === 'running' ? audio : null;
    } catch {
      setUnavailable(true);
      return null;
    }
  }, []);

  const ring = useCallback((audio: AudioContext) => {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    const now = audio.currentTime;
    tone.frequency.setValueAtTime(660, now);
    volume.gain.setValueAtTime(0, now);
    volume.gain.linearRampToValueAtTime(0.045, now + 0.018);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.33);
    tone.connect(volume);
    volume.connect(audio.destination);
    tone.start(now);
    tone.stop(now + 0.35);
  }, []);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) setEnabled(storedSound());
    };
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      void ctx.current?.close().catch(() => {});
      ctx.current = null;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onGesture = () => {
      if (ctx.current?.state !== 'running') void unlock();
    };
    document.addEventListener('pointerup', onGesture);
    document.addEventListener('keydown', onGesture);
    return () => {
      document.removeEventListener('pointerup', onGesture);
      document.removeEventListener('keydown', onGesture);
    };
  }, [enabled, unlock]);

  function toggle() {
    if (!enabled) void unlock();
    setEnabled(!enabled);
    try { localStorage.setItem(KEY, enabled ? '0' : '1'); } catch { /* In-memory preference only. */ }
  }

  const preview = async () => {
    const audio = await unlock();
    if (audio) ring(audio);
  };

  function notify() {
    // Only the foreground tab is audible, even when several tabs receive the same event.
    if (!enabled || document.hidden || !document.hasFocus() || ctx.current?.state !== 'running') return;
    if (performance.now() - last.current < COOLDOWN_MS) return;
    last.current = performance.now();
    ring(ctx.current);
  }

  return { enabled, toggle, notify, preview, unavailable };
}
