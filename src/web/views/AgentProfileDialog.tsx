import { Activity, Pause, Play, Plus, Star, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AGENT_ACTIVITY_STATES, type AgentActivityState, type AgentProfile, type AgentProfileMedia } from '../../shared/agent-profile';
import { usePresence } from '../hooks/chat';
import { useFleetSignal } from '../hooks/fleet-socket';
import { useReducedMotion } from '../hooks/reduced-motion';
import { api } from '../lib/api';
import { Avatar, LoadingRows, Sheet } from './WorkspaceParts';
import './agent-profile.css';

const labels: Record<AgentActivityState, string> = {
  working: 'Trabalhando', idle: 'Ocioso', thinking: 'Pensando', typing: 'Digitando', waiting: 'Aguardando', milestone: 'Comemorando',
};
const photos = ['image/jpeg', 'image/png', 'image/webp'];
const videos = ['video/mp4', 'video/webm'];

async function clipDuration(file: File) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('Não foi possível ler a duração do vídeo.'));
      const timer = window.setTimeout(fail, 10000);
      video.onloadedmetadata = () => { clearTimeout(timer); resolve(video.duration); };
      video.onerror = () => { clearTimeout(timer); fail(); };
      video.preload = 'metadata';
      video.src = url;
    });
    if (!Number.isFinite(duration) || duration < 5 || duration > 10) throw new Error('O vídeo deve durar de 5 a 10 segundos.');
    return duration;
  } finally {
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function Picker({ title, state, upload }: {
  title: string; state?: AgentActivityState; upload(file: File, state?: AgentActivityState): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const Icon = state ? Upload : Plus;
  return <>
    <button className="nw-control" type="button" onClick={() => input.current?.click()}
      aria-label={state ? title + ': ' + labels[state] : title}><Icon aria-hidden size={15} />{title}</button>
    <input type="file" hidden ref={input} accept={(state ? videos : photos).join(',')} onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) upload(file, state);
    }} />
  </>;
}

type Props = { slug: string; onClose(): void };

export function AgentProfileDialog(props: Props) {
  return <Profile key={props.slug} {...props} />;
}

function Profile({ slug, onClose }: Props) {
  const [profile, setProfile] = useState<AgentProfile>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ name: '', role: '' });
  const [preview, setPreview] = useState<AgentProfileMedia>();
  const [remove, setRemove] = useState<AgentProfileMedia>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [badPhoto, setBadPhoto] = useState<string>();
  const [hidden, setHidden] = useState(document.hidden);
  const reduce = useReducedMotion();
  const agent = usePresence().data?.agents.find(a => a.slug === slug);
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    api.agentProfile(slug, next.signal).then(data => {
      if (!next.signal.aborted) setProfile(data);
    }).catch((e: Error) => { if (!next.signal.aborted) setError(e.message); });
  }, [slug]);
  useEffect(() => {
    refresh();
    const visibility = () => {
      setHidden(document.hidden);
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.current?.abort();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [refresh]);
  useFleetSignal(s => {
    if (s.kind === 'resync' || s.kind === 'chat-decisions' || (s.kind === 'agent-profile' && s.slug === slug)) refresh();
  });
  const expiresAt = profile?.activity?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    if (expiresAt <= Date.now()) {
      setProfile(p => p?.activity?.expiresAt === expiresAt ? { ...p, activity: null } : p);
      return;
    }
    const timer = window.setTimeout(() => {
      setProfile(p => p?.activity?.expiresAt === expiresAt ? { ...p, activity: null } : p);
      refresh();
    }, expiresAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [expiresAt, refresh]);

  async function mutate(action: () => Promise<AgentProfile>, closeEditor = false) {
    setBusy(true);
    setError('');
    try {
      const saved = await action();
      controller.current?.abort();
      setProfile(saved);
      if (closeEditor) setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível atualizar o perfil.');
    } finally { setBusy(false); }
  }
  function upload(file: File, state?: AgentActivityState) {
    void mutate(async () => {
      if (!(state ? videos : photos).includes(file.type)) throw new Error('Formato de arquivo não permitido.');
      if (!file.size || file.size > 8 * 1024 ** 2) throw new Error('Escolha um arquivo não vazio de até 8 MiB.');
      return api.uploadAgentProfileMedia(slug, file, state
        ? { kind: 'clip', state, durationSeconds: await clipDuration(file) }
        : { kind: 'photo' });
    });
  }

  const state = profile?.activity && profile.activity.expiresAt > Date.now() ? profile.activity.state : null;
  const clip = state && profile?.clips[state];
  const decision = state === 'waiting' && profile?.activity?.source === 'decision';
  // A listener socket is optional for MCP reports. A decision alone does not imply a live agent.
  const signal = state && (profile?.activity?.live ?? !decision);
  const active = clip && (agent?.online || signal) && !reduce && failed !== clip.id;
  const photo = profile?.photos.find(p => p.id === profile.primaryPhotoId) ?? profile?.photos[0];
  const activity = decision ? 'Aguardando você' : state ? labels[state] : 'Sem atividade recente';

  return <Sheet title="Perfil do agente" onClose={onClose} locked={busy}>
    <div className="ah-profile">
      {!profile && !error && <LoadingRows label="Carregando perfil" />}
      {!profile && error && <button className="nw-control" onClick={() => { setError(''); refresh(); }}>Tentar novamente</button>}
      {profile && <>
        <div className="ah-profile-tabs">
          <button className="nw-control" disabled={busy} aria-pressed={!editing} onClick={() => { setError(''); setEditing(false); }}>Perfil</button>
          <button className="nw-control" disabled={busy} aria-pressed={editing} onClick={() => {
            if (!editing) { setDraft({ name: profile.name, role: profile.role }); setEditing(true); setError(''); }
          }}>Editar perfil</button>
        </div>
        {!editing ? <>
          <div className="ah-portrait">
            {photo && badPhoto !== photo.id ? <img src={photo.url} alt={profile.name} onError={() => setBadPhoto(photo.id)} /> : <Avatar agent={agent} name={slug} />}
            {clip && active && !paused && !hidden && !preview &&
              <video key={clip.id} src={clip.url} muted autoPlay loop playsInline aria-hidden onError={() => setFailed(clip.id)} />}
            <span>{activity}</span>
            {active && <button className="nw-control" aria-label={paused ? 'Retomar animação' : 'Pausar animação'}
              onClick={() => setPaused(!paused)}>{paused ? <Play size={16} /> : <Pause size={16} />}</button>}
          </div>
          <div className="ah-profile-row">
            <div><h3>{profile.name}</h3><p className="nw-note">{profile.role}</p></div>
            <span className="ah-presence">{agent?.online ? 'No chat' : signal ? 'Atividade informada' : 'Sem sinal'}</span>
          </div>
          <div className="ah-activity" role="status">
            <Activity size={18} aria-hidden /><div><strong>{activity}</strong>
              <p className="nw-note">@{slug} · {clip && failed === clip.id ? 'Vídeo indisponível' : active && !paused ? 'Vídeo por atividade' : photo && badPhoto !== photo.id ? 'Foto do perfil' : 'Avatar padrão'}</p>
            </div>
          </div>
        </> : <form onSubmit={e => {
          e.preventDefault();
          void mutate(() => api.updateAgentProfile(slug, { name: draft.name.trim(), role: draft.role.trim() }), true);
        }}>
          <label>Nome<input className="nw-field" required disabled={busy} maxLength={80} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
          <label>Função<input className="nw-field" disabled={busy} maxLength={120} value={draft.role} onChange={e => setDraft({ ...draft, role: e.target.value })} /></label>
          <button className="nw-control nw-primary" disabled={busy || !draft.name.trim()}>Salvar dados</button>
          <p className="nw-note">Alterações nas fotos e nos vídeos são salvas na hora. Até 8 MiB por arquivo.</p>
        </form>}
        <fieldset disabled={busy}>
          <div className="ah-profile-row"><h4>Galeria · {profile.photos.length}</h4>
            {editing && profile.photos.length < 12 && <Picker title="Adicionar foto" upload={upload} />}</div>
          {editing && <p className="nw-note">JPG, PNG ou WebP · até 12 fotos</p>}
          {!profile.photos.length && !editing && <p className="nw-note">Nenhuma foto adicionada.</p>}
          <div className="ah-gallery">
            {profile.photos.map(p => <div key={p.id}>
              <button className="ah-thumbnail" aria-label={'Ampliar ' + p.name + (photo === p ? ' · foto principal' : '')} onClick={() => setPreview(p)}>
                <img alt="" src={p.url} loading="lazy" />
                {photo === p && <Star fill="currentColor" size={19} aria-hidden />}
              </button>
              {editing && <div className="ah-profile-row">
                <button className="nw-control" title="Definir como principal" aria-label={'Definir como principal: ' + p.name} disabled={photo === p}
                  onClick={() => void mutate(() => api.updateAgentProfile(slug, { primaryPhotoId: p.id }))}><Star size={15} /></button>
                <button className="nw-control" aria-label={'Remover ' + p.name} onClick={() => setRemove(p)}><Trash2 size={15} /></button>
              </div>}
            </div>)}
          </div>
          {editing && <>
            <h4>Vídeos por atividade</h4>
            <p className="nw-note">MP4 ou WebM · 5 a 10 s · reprodução sem som</p>
            {AGENT_ACTIVITY_STATES.map(key => {
              const media = profile.clips[key];
              return <div key={key} className="ah-profile-row ah-clip">
                <strong>{labels[key]}</strong>
                {media && <button className="nw-control" aria-label={'Ver vídeo: ' + labels[key]} onClick={() => setPreview(media)}><Play size={15} /></button>}
                <Picker state={key} title={media ? 'Trocar' : 'Adicionar'} upload={upload} />
                {media && <button className="nw-control" aria-label={'Remover vídeo: ' + labels[key]} onClick={() => setRemove(media)}><Trash2 size={15} /></button>}
              </div>;
            })}
          </>}
        </fieldset>
      </>}
      {busy && <p role="status">Salvando…</p>}
      {error && <p role="alert">{error}</p>}
      {preview && <Sheet title={preview.name} onClose={() => setPreview(undefined)} variant="attachment">
        {preview.type.startsWith('video/') ? <video src={preview.url} playsInline muted controls /> : <img src={preview.url} alt={preview.name} />}
      </Sheet>}
      {remove && <Sheet title="Remover arquivo?" onClose={() => setRemove(undefined)}>
        <p>{remove.name}</p>
        <button className="nw-control" onClick={() => setRemove(undefined)}>Cancelar</button>
        <button className="nw-control nw-primary" onClick={() => {
          setRemove(undefined);
          void mutate(() => api.deleteAgentProfileMedia(slug, remove.id));
        }}>Remover</button>
      </Sheet>}
    </div>
  </Sheet>;
}
