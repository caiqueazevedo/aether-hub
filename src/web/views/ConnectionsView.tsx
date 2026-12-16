import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { AgentPresence } from '../../shared/types';
import { StatusDot } from '../components/StatusDot';
import { usePresence } from '../hooks/chat';
import { api } from '../lib/api';
import { hubOrigin, listenerCommand, mcpCommand } from '../lib/chat';
import { formatAgo } from '../lib/format';
import { AgentProfileDialog } from './AgentProfileDialog';
import { Avatar, LoadingRows, SearchField, Sheet } from './WorkspaceParts';

const field = 'nw-field';
const kindLabel = (agent: AgentPresence) => agent.kind === 'runtime' ? 'Runtime' : 'Claude Code';

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyFailed(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopyFailed(true);
      setCopied(false);
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-white/60">{label}</span>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded-[9px] border border-white/10 bg-black/50 px-3 py-2 font-mono text-xs text-white/90">{value}</code>
        <button type="button" onClick={copy} aria-label={`Copiar: ${label}`} className="nw-control">
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </button>
      </div>
      <span role="status" className="nw-note">{copyFailed ? 'Não foi possível copiar. Selecione o conteúdo e copie manualmente.' : copied ? 'Copiado' : ''}</span>
    </div>
  );
}

/** Shown once, right after a token is issued: the hub keeps only its hash. */
function TokenCard({ slug, token, onClose }: { slug: string; token: string; onClose(): void }) {
  const origin = hubOrigin();
  return (
    <section className="grid min-w-0 gap-3" aria-label={`Token de ${slug}`}>
      <div>
        <p className="eyebrow">Token de @{slug}</p>
        <p className="mt-1 text-sm text-white/70">Copie agora: ele não aparece de novo. Gerar outro invalida este.</p>
      </div>
      <CopyLine label="Token" value={token} />
      <CopyLine label="1. Ferramentas no Claude Code (MCP): rode no terminal do PC" value={mcpCommand(origin, token)} />
      <CopyLine label={`2. Ouvinte: deixe rodando na pasta do agent-hub para @${slug} responder no chat`} value={listenerCommand(origin, token, slug)} />
      <div>
        <button type="button" onClick={onClose} className="nw-control nw-primary">
          Já copiei
        </button>
      </div>
    </section>
  );
}

function ConnectForm({ onIssued, busy, setBusy }: { onIssued(slug: string, token: string): void; busy: boolean; setBusy(value: boolean): void }) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const s = slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(s)) return setError('Slug: letras minúsculas, números e hífen, como "gerente".');
    setBusy(true);
    setError(null);
    try {
      const { token } = await api.connectAgent({ slug: s, name: name.trim() || s, description: 'Conectado pelo chat' });
      setSlug('');
      setName('');
      onIssued(s, token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid min-w-0 gap-3" aria-label="Conectar um agente">
      <div>
        <p className="font-semibold">Agente de runtime</p>
        <p className="mt-1 text-sm text-white/60">Cria o agente e mostra o token com os comandos para o Claude Code. Para um agente que já existe, use “Novo token” na lista. Pessoas entram pelo Cloudflare Access.</p>
      </div>
      <div className="grid min-w-0 gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm text-white/60">Slug</span>
          <input required autoCapitalize="none" autoComplete="off" maxLength={49} value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="gerente" className={`${field} font-mono text-sm`} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm text-white/60">Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Gerente" maxLength={80} className={field} />
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-err">{error}</p>}
      <div>
        <button type="submit" disabled={busy} className="nw-control nw-primary">
          {busy ? 'Criando…' : 'Criar e gerar token'}
        </button>
      </div>
    </form>
  );
}



function AgentRow({ agent, onRotate, onRemove, onProfile }: { agent: AgentPresence; onRotate(): void; onRemove(): void; onProfile(trigger: HTMLButtonElement): void }) {
  return (
    <li className="nw-contact">
      <div className="nw-identity">
        <button type="button" className="nw-agent-profile-trigger" aria-haspopup="dialog" aria-label={`Abrir perfil de ${agent.name}`}
          onClick={e => onProfile(e.currentTarget)}><Avatar agent={agent} name={agent.slug} /></button>
        <div className="min-w-0">
          <Link to={`/agents/${agent.slug}`} className="font-bold hover:underline">{agent.name}</Link>
          <p className="nw-note">@{agent.slug}</p>
        </div>
      </div>
      <div><span className="nw-cell-label">Tipo</span>{kindLabel(agent)}</div>
      <div>
        <span className="nw-cell-label">Chat</span>
        <span className={agent.online ? 'text-ok' : 'nw-warning'}>{agent.online ? 'Ouvinte ligado' : 'Sem ouvinte'}</span>
      </div>
      <div><span className="nw-cell-label">Atividade</span><StatusDot status={agent.status} /></div>
      <div><span className="nw-cell-label">Último sinal</span>{agent.lastSeenAt ? formatAgo(agent.lastSeenAt) : 'Nunca'}</div>
      <div className="nw-cell-actions">
        <Link className="nw-link" to={`/agents/${agent.slug}`} aria-label={`Detalhes de ${agent.name}`}>Detalhes</Link>
        {agent.kind === 'runtime' && (
          <button type="button" className="nw-link" onClick={onRotate} aria-label={`Novo token de ${agent.name}`}>
            <KeyRound className="size-3.5" aria-hidden /> Novo token
          </button>
        )}
        <button type="button" className="nw-link text-err" aria-haspopup="dialog" onClick={onRemove} aria-label={`Remover ${agent.name}`}>
          <Trash2 className="size-3.5" aria-hidden /> Remover
        </button>
      </div>
    </li>
  );
}

const SHEET_TITLES = {
  create: 'Conectar um agente',
  rotate: 'Substituir token',
  issued: 'Configurar conexão',
  remove: 'Remover agente',
  removed: 'Agente removido',
} as const;

type Flow =
  | { kind: 'create' }
  | { kind: 'rotate'; slug: string }
  | { kind: 'issued'; slug: string; token: string }
  | { kind: 'remove'; slug: string; name: string }
  | { kind: 'removed'; slug: string };

export function ConnectionsView() {
  const presence = usePresence();
  const { data } = presence;
  const [people, setPeople] = useState(false);
  const [query, setQuery] = useState('');
  const [openProfile, setOpenProfile] = useState<{ slug: string; trigger: HTMLButtonElement }>();
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const term = query.trim().toLocaleLowerCase('pt-BR');
  const agents = data?.agents.filter((agent) =>
    `${agent.name} @${agent.slug} ${kindLabel(agent)}`.toLocaleLowerCase('pt-BR').includes(term)) ?? [];
  const members = data?.members.filter((member) => member.email.toLowerCase().includes(term)) ?? [];

  function onIssued(slug: string, token: string) {
    setFlow({ kind: 'issued', slug, token });
    presence.reload();
  }

  async function rotate(slug: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onIssued(slug, await api.rotateToken(slug));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(slug: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeAgent(slug);
      setFlow({ kind: 'removed', slug });
      presence.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setFlow(null);
    setError(null);
  }

  return (
    <div className="nw-page">
      <header className="nw-heading">
        <h1>Conexões</h1>
        <button type="button" className="nw-control nw-primary" aria-haspopup="dialog" onClick={() => setFlow({ kind: 'create' })}>
          <Plus className="size-4" aria-hidden /> Conectar
        </button>
      </header>
      <div className="nw-switches" role="group" aria-label="Tipo de conexão">
        <button type="button" className="nw-control" aria-pressed={!people} onClick={() => { setPeople(false); setQuery(''); }}>
          Agentes {data?.agents.length}
        </button>
        <button type="button" className="nw-control" aria-pressed={people} onClick={() => { setPeople(true); setQuery(''); }}>
          Pessoas {data?.members.length}
        </button>
      </div>
      <SearchField label={people ? 'Buscar por e-mail' : 'Buscar nome ou tipo'} value={query} onChange={setQuery} />
      {presence.error && <p role="alert" className="text-err">{presence.error}</p>}
      {presence.loading && <LoadingRows label="Carregando conexões" />}
      {data && (people ? (
        <section aria-label="Pessoas">
          <p className="nw-note mb-3">Pessoas entram pelo Cloudflare Access. Online indica que o painel está aberto.</p>
          <ul className="grid gap-1.5">
            {members.map((m) => (
              <li key={m.email} className="nw-card flex flex-wrap items-center gap-3 p-3">
                <Avatar name={m.email} kind="human" />
                <strong className="min-w-0 flex-[1_1_10rem]">{m.email}{m.email === data.me && ' (você)'}</strong>
                <span className={m.online ? 'text-ok' : 'nw-note'}>{m.online ? 'Online' : 'Offline'}</span>
                <span className="nw-note">Último sinal: {formatAgo(m.lastSeenAt)}</span>
              </li>
            ))}
          </ul>
          {!members.length && <p role="status">Nenhuma pessoa encontrada.</p>}
        </section>
      ) : (
        <section aria-label="Agentes">
          <div className="nw-contact nw-table-head" aria-hidden>
            <span>Nome</span><span>Tipo</span><span>Chat</span><span>Atividade</span><span>Último sinal</span><span>Ações</span>
          </div>
          <ul className="grid gap-1.5">
            {agents.map((a) => <AgentRow key={a.slug} agent={a} onProfile={trigger => setOpenProfile({ slug: a.slug, trigger })} onRotate={() => setFlow({ kind: 'rotate', slug: a.slug })} onRemove={() => setFlow({ kind: 'remove', slug: a.slug, name: a.name })} />)}
          </ul>
          {!agents.length && <p role="status">{term ? 'Nenhum agente encontrado.' : 'Nenhum agente ainda.'}</p>}
          <p className="nw-note mt-3">Ouvinte ligado indica que o agente escuta o chat. A atividade mostra o estado de execução.</p>
        </section>
      ))}
      {openProfile && <AgentProfileDialog key={openProfile.slug} slug={openProfile.slug} onClose={() => {
        const { trigger } = openProfile;
        setOpenProfile(undefined);
        presence.reload();
        requestAnimationFrame(() => { if (trigger.isConnected) trigger.focus(); });
      }} />}
      {flow && (
        <Sheet key={flow.kind} locked={busy} onClose={close} title={SHEET_TITLES[flow.kind]}>
          {flow.kind === 'create' && <ConnectForm onIssued={onIssued} busy={busy} setBusy={setBusy} />}
          {flow.kind === 'issued' && <TokenCard slug={flow.slug} token={flow.token} onClose={close} />}
          {flow.kind === 'rotate' && (
            <div className="grid gap-3">
              <p>Gerar um novo token para <strong>@{flow.slug}</strong> invalida o atual imediatamente. Será preciso atualizar o agente.</p>
              {error && <p role="alert" className="text-err">{error}</p>}
              <div className="nw-switches">
                <button type="button" className="nw-control" disabled={busy} onClick={close}>Cancelar</button>
                <button type="button" className="nw-control nw-primary" disabled={busy} onClick={() => void rotate(flow.slug)}>
                  {busy ? 'Gerando…' : 'Substituir token'}
                </button>
              </div>
            </div>
          )}
          {flow.kind === 'remove' && (
            <div className="grid gap-3">
              <p>Remover <strong>{flow.name}</strong> (@{flow.slug}) do hub?</p>
              <ul className="grid list-disc gap-1 pl-5 text-sm text-white/70">
                <li>O token deixa de funcionar na hora e o ouvinte conectado cai.</li>
                <li>O agente sai das listas, das salas do chat e do grafo; quem respondia a ele fica sem superior.</li>
                <li>O histórico continua: execuções, mensagens, issues e decisões seguem com o nome dele.</li>
                <li>O slug @{flow.slug} fica reservado e não pode ser usado de novo.</li>
              </ul>
              {error && <p role="alert" className="text-err">{error}</p>}
              <div className="nw-switches">
                <button type="button" className="nw-control" disabled={busy} onClick={close}>Cancelar</button>
                <button type="button" className="nw-control nw-primary" disabled={busy} onClick={() => void remove(flow.slug)}>
                  <Trash2 className="size-4" aria-hidden /> {busy ? 'Removendo…' : `Remover @${flow.slug}`}
                </button>
              </div>
            </div>
          )}
          {flow.kind === 'removed' && (
            <div className="grid gap-3">
              <p role="status">@{flow.slug} foi removido. O histórico dele continua no hub.</p>
              <div>
                <button type="button" className="nw-control nw-primary" onClick={close}>Fechar</button>
              </div>
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
