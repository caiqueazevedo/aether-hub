import { useEffect, useRef, useState } from 'react';
import type { AgentProfileMedia } from '../../shared/agent-profile';

/** Keep showing the photo/avatar until the first video frames actually start playing. */
export function AgentProfileVideo({ clip, onUnavailable, loop = true }: {
  clip: AgentProfileMedia; onUnavailable(): void; loop?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const onFailure = useRef(onUnavailable);
  const [playing, setPlaying] = useState(false);
  useEffect(() => { onFailure.current = onUnavailable; }, [onUnavailable]);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = true;
    let cancelled = false;
    void video.play()?.catch(() => { if (!cancelled) onFailure.current(); });
    return () => { cancelled = true; };
  }, [clip.url]);
  return <video ref={ref} src={clip.url} muted autoPlay loop={loop} playsInline aria-hidden
    style={{ opacity: playing ? 1 : 0 }} onPlaying={() => setPlaying(true)}
    onTimeUpdate={event => {
      if (!loop && event.currentTarget.currentTime >= 5) {
        event.currentTarget.pause();
        setPlaying(false);
      }
    }} onError={onUnavailable} onEnded={() => { if (!loop) setPlaying(false); }} />;
}
