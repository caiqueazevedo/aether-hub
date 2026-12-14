import { Check, Copy, KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { AgentPresence } from '../../shared/types';
import { StatusDot } from '../components/StatusDot';
import { usePresence } from '../hooks/chat';
import { api } from '../lib/api';
import { hubOrigin, listenerCommand, mcpCommand } from '../lib/chat';
import { formatAgo } from '../lib/format';

const field =
  'rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none placeholder:text-white/30 focus:border-acc-40';

function OnlineDot({ online, label }: { online: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm">
      <span aria-hidden className={`size-2.5 rounded-full ${online ? 'bg-ok' : 'border-2 border-white/30'}`} />
      <span className={online ? 'text-white/90' : 'text-white/50'}>{label}</span>
    </span>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-white/60">{label}</span>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded-[9px] border border-white/10 bg-black/50 px-3 py-2 font-mono text-xs text-white/90">{value}</code>
        <button type="button" onClick={copy} aria-label={`Copiar: ${label}`} className="rounded-[9px] border border-white/15 p-2 text-white/70 hover:text-white">
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </button>
      </div>
    </div>
  );
}

/** Shown once, right after a token is issued: the hub keeps only its hash. */
function TokenCard({ slug, token, onClose }: { slug: string; token: string; onClose(): void }) {
  const origin = hubOrigin();
  return (
    <section className="glass flex flex-col gap-3 border-acc-40 p-5" aria-label={`Token de ${slug}`}>
      <div>
        <p className="eyebrow">Token de @{slug}</p>
        <p className="mt-1 text-sm text-white/70">Copie agora: ele não aparece de novo. Gerar outro invalida este.</p>
      </div>
      <CopyLine label="Token" value={token} />
      <CopyLine label="1. Ferramentas no Claude Code (MCP): rode no terminal do PC" value={mcpCommand(origin, token)} />
      <CopyLine label={`2. Ouvinte: deixe rodando na pasta do agent-hub para @${slug} responder no chat`} value={listenerCommand(origin, token, slug)} />
      <div>
        <button type="button" onClick={onClose} className="rounded-[9px] border border-white/15 px-3 py-2 text-sm text-white/80 hover:text-white">
          Já copiei
        </button>
      </div>
    </section>
  );
}

function ConnectForm({ onIssued }: { onIssued(slug: string, token: string): void }) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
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
    <form onSubmit={submit} className="glass flex flex-col gap-3 p-5" aria-label="Conectar um agente">
      <div>
        <p className="eyebrow">Conectar um agente</p>
        <p className="mt-1 text-sm text-white/60">Cria o agente e mostra o token com os comandos para o Claude Code. Para um agente que já existe, use "Novo token" na lista.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm text-white/60">Slug</span>
          <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="gerente" className={`${field} font-mono text-sm`} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm text-white/60">Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Gerente" maxLength={80} className={field} />
        </label>
      </div>
      {error && <p className="text-sm text-err">{error}</p>}
      <div>
        <button type="submit" disabled={busy} className="rounded-[9px] bg-acc px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
          Criar e gerar token
        </button>
      </div>
    </form>
  );
}

function AgentRowItem({ agent, onIssued }: { agent: AgentPresence; onIssued(slug: string, token: string): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rotate() {
    if (!confirm(`Gerar um novo token para @${agent.slug}? O token atual para de funcionar na hora.`)) return;
    setBusy(true);
    setError(null);
    try {
      onIssued(agent.slug, await api.rotateToken(agent.slug));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr className="border-t border-white/5">
      <td className="py-2 pr-3">
        <Link to={`/agents/${agent.slug}`} className="text-sm text-white hover:underline">
          {agent.name}
        </Link>
        <p className="meta text-[11px]">@{agent.slug}</p>
      </td>
      <td className="py-2 pr-3">
        <OnlineDot online={agent.online} label={agent.online ? 'Ouvinte ligado' : 'Sem ouvinte'} />
      </td>
      <td className="py-2 pr-3">
        <StatusDot status={agent.status} />
      </td>
      <td className="meta py-2 pr-3 text-[11px]">{agent.lastSeenAt ? formatAgo(agent.lastSeenAt) : 'nunca'}</td>
      <td className="py-2 text-right">
        {agent.kind === 'runtime' && (
          <button type="button" onClick={rotate} disabled={busy} className="inline-flex items-center gap-1.5 rounded-[9px] border border-white/15 px-2.5 py-1 text-xs text-white/70 hover:text-white disabled:opacity-40">
            <KeyRound className="size-3.5" aria-hidden />
            Novo token
          </button>
        )}
        {error && <p className="mt-1 text-xs text-err">{error}</p>}
      </td>
    </tr>
  );
}

export function ConnectionsView() {
  const presence = usePresence();
  const [issued, setIssued] = useState<{ slug: string; token: string } | null>(null);
  const data = presence.data;

  function onIssued(slug: string, token: string) {
    setIssued({ slug, token });
    presence.reload();
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="eyebrow">Conexões</p>
        <h1 className="mt-1 text-2xl font-light tracking-[-0.03em] text-white">Quem está autenticado</h1>
        {data && <p className="mt-1 text-sm text-white/60">Você entrou como {data.me}.</p>}
      </header>

      {presence.error && <p className="text-sm text-err">{presence.error}</p>}
      {presence.loading && <p className="meta">Carregando…</p>}

      {issued && <TokenCard slug={issued.slug} token={issued.token} onClose={() => setIssued(null)} />}

      {data && (
        <>
          <section className="glass p-5" aria-label="Pessoas">
            <p className="eyebrow">Pessoas</p>
            <p className="mt-1 text-sm text-white/60">Entram pelo login do Cloudflare Access. Online é quem está com o painel aberto agora.</p>
            <ul className="mt-3 flex flex-col gap-2">
              {data.members.map((m) => (
                <li key={m.email} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <OnlineDot online={m.online} label={m.email === data.me ? `${m.email} (você)` : m.email} />
                  <span className="meta text-[11px]">visto {formatAgo(m.lastSeenAt)}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="glass overflow-x-auto p-5" aria-label="Agentes">
            <p className="eyebrow">Agentes</p>
            <p className="mt-1 text-sm text-white/60">Entram por token. "Ouvinte ligado" quer dizer que o agente está escutando o chat agora e responde quando é chamado.</p>
            <table className="mt-3 w-full min-w-[560px] text-left">
              <thead>
                <tr className="meta text-[11px]">
                  <th className="pb-2 font-normal">Agente</th>
                  <th className="pb-2 font-normal">Chat</th>
                  <th className="pb-2 font-normal">Status</th>
                  <th className="pb-2 font-normal">Último sinal</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <AgentRowItem key={a.slug} agent={a} onIssued={onIssued} />
                ))}
              </tbody>
            </table>
            {!data.agents.length && <p className="meta mt-3">Nenhum agente ainda.</p>}
          </section>

          <ConnectForm onIssued={onIssued} />
        </>
      )}
    </div>
  );
}
