import { useEffect, useState } from 'react';
import type { AgentProfile } from '../../shared/agent-profile';

export function profileVisual(profile?: AgentProfile, online = false, now = Date.now()) {
  const activity = profile?.activity && profile.activity.expiresAt > now ? profile.activity : null;
  const live = !!activity && (activity.live ?? activity.source !== 'decision');
  const exact = activity && (online || live) ? profile?.clips[activity.state] : undefined;
  return {
    activity,
    live,
    clip: exact ?? profile?.clips.idle,
    idleFallback: !exact && !!profile?.clips.idle,
    photo: profile?.photos.find(p => p.id === profile.primaryPhotoId) ?? profile?.photos[0],
  };
}

export function useProfileVisibility() {
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const sync = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return !hidden;
}
