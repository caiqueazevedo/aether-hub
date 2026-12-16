import { useEffect, useRef, useState } from 'react';
import type { AgentProfile } from '../../shared/agent-profile';
import type { AgentPresence } from '../../shared/types';
import { useFleetSignal } from '../hooks/fleet-socket';
import { api } from '../lib/api';
import { profileVisual, useProfileVisibility } from '../lib/agent-profile-visual';
import { AgentProfileVideo } from './AgentProfileVideo';
import { Avatar } from './WorkspaceParts';
import './agent-profile.css';

export function useChatAgentProfiles(slugs: string[]) {
  const key = JSON.stringify([...slugs].sort());
  const pageVisible = useProfileVisibility();
  const [profiles, setProfiles] = useState(() => new Map<string, AgentProfile>());
  const reload = useRef<(slug?: string) => void>(() => {});
  useFleetSignal(event => {
    if (event.kind === 'agent-profile') reload.current(event.slug);
    else if (event.kind === 'resync' || event.kind === 'chat-decisions') reload.current();
  });

  useEffect(() => {
    if (!pageVisible) return;
    const authors = JSON.parse(key) as string[];
    const requests = new Map<string, AbortController>();
    const load = (slug: string) => {
      requests.get(slug)?.abort();
      const next = new AbortController();
      requests.set(slug, next);
      void Promise.resolve().then(() => next.signal.aborted ? undefined : api.agentProfile(slug, next.signal))
        .then(profile => {
          if (profile && !next.signal.aborted) setProfiles(previous => new Map(previous).set(slug, profile));
        }).catch(() => {
          if (!next.signal.aborted) setProfiles(previous => {
            if (!previous.has(slug)) return previous;
            const result = new Map(previous);
            result.delete(slug);
            return result;
          });
        }).finally(() => { if (requests.get(slug) === next) requests.delete(slug); });
    };
    reload.current = slug => { for (const author of authors) if (!slug || slug === author) load(author); };
    setProfiles(previous => new Map([...previous].filter(([slug]) => authors.includes(slug))));
    reload.current();
    return () => { reload.current = () => {}; for (const request of requests.values()) request.abort(); };
  }, [key, pageVisible]);

  return { profiles, pageVisible };
}

export function ChatAgentPortrait({ slug, agent, profile, animate }: {
  slug: string; agent?: AgentPresence; profile?: AgentProfile; animate: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [badPhoto, setBadPhoto] = useState<string>();
  const [, refreshExpiration] = useState(0);
  const expiresAt = profile?.activity?.expiresAt;
  useEffect(() => {
    if (!animate || !expiresAt || expiresAt <= Date.now()) return;
    const timer = window.setTimeout(() => refreshExpiration(n => n + 1), expiresAt - Date.now() + 1);
    return () => window.clearTimeout(timer);
  }, [animate, expiresAt]);
  const { clip, photo } = profileVisual(profile, agent?.online);
  const shouldObserve = animate && !!clip && failed !== clip.id;
  useEffect(() => {
    if (!shouldObserve || !ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting && entry.intersectionRatio >= 0.5), { threshold: 0.5 });
    observer.observe(ref.current);
    return () => { observer.disconnect(); setVisible(false); };
  }, [shouldObserve]);
  return <span ref={ref} className="ah-chat-portrait" aria-hidden>
    <Avatar name={slug} agent={agent} />
    {photo && badPhoto !== photo.id && <img src={photo.url} alt="" loading="lazy" onError={() => setBadPhoto(photo.id)} />}
    {clip && shouldObserve && visible && <AgentProfileVideo key={clip.id} clip={clip} loop={false} onUnavailable={() => setFailed(clip.id)} />}
  </span>;
}
