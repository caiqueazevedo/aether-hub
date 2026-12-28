import { ArrowLeft, ExternalLink, Info, Pause, Play, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { SalesConversationDetail, SalesConversationSummary, SalesMessage } from '../../shared/types';
import { api } from '../lib/api';
import {
  AUTHOR_NAMES,
  avatarTone,
  formatBrl,
  formatClock,
  formatFull,
  groupByDay,
  initials,
  listTime,
  METHOD_LABELS,
  parseBody,
  PAYMENT_STATUS,
  previewLine,
  PRODUCT_NAMES,
  STAGE_LABELS,
} from '../lib/site-sales';
import { LoadingRows } from './WorkspaceParts';
import './site-sales.css';

/** The pilot's admin stays the place for the other tabs and for replies. */
const SITE_SALES_ADMIN = 'https://site-sales.caiqueazevedo.com.br/admin';
const POLL_MS = 20_000;

type Filter = 'all' | 'waiting';

/** Runs `tick` now and every `ms` while the tab is visible, and again when it comes back. */
function usePolling(tick: () => void, ms: number) {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    latest.current();
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') latest.current(); }, ms);
    const onVisible = () => { if (document.visibilityState === 'visible') latest.current(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [ms]);
}

function Avatar({ name, seed }: { name: string; seed: string }) {
  return <span className={`ss-avatar ss-tone-${avatarTone(seed)}`} aria-hidden>{initials(name)}</span>;
}

function ConversationList({ items, selected, now }: { items: SalesConversationSummary[]; selected: string | undefined; now: Date }) {
  if (!items.length) return <p className="nw-note ss-empty">Nenhuma conversa aqui.</p>;
  return (
    <ul className="ss-list" aria-label="Conversas">
      {items.map((c) => (
        <li key={c.id}>
          <Link to={`/vendas/c/${c.id}`} className="ss-row" aria-current={c.id === selected ? 'page' : undefined}>
            <Avatar name={c.businessName} seed={c.leadId} />
            <span className="ss-row-main">
              <span className="ss-row-top">
                <strong className="ss-row-name">{c.businessName}</strong>
                <time className="ss-row-time" dateTime={c.lastActivityAt}>{listTime(c.lastActivityAt, now)}</time>
              </span>
              <span className="ss-row-preview">{previewLine(c.lastMessage)}</span>
              <span className="ss-row-tags">
                <span className="ss-tag">{STAGE_LABELS[c.stage] ?? c.stage}</span>
                {c.handoffReason && <span className="ss-tag ss-tag--wait">Aguardando você</span>}
                {c.botPaused && !c.handoffReason && <span className="ss-tag ss-tag--paused">Bot pausado</span>}
                {c.paid && <span className="ss-tag ss-tag--paid">Pago</span>}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Bubble({ message }: { message: SalesMessage }) {
  const parsed = parseBody(message.body);
  const name = AUTHOR_NAMES[message.author];
  return (
    <div className={`ss-bubble ss-bubble--${message.direction} ss-bubble--${message.author}`}>
      {parsed.template && <span className="ss-bubble-label">Template de primeiro contato</span>}
      {name && !parsed.template && <span className="ss-bubble-label">{name}</span>}
      <p className="ss-bubble-text">{parsed.text}</p>
      {parsed.buttons.length > 0 && (
        <span className="ss-bubble-buttons">
          {parsed.buttons.map((b) =>
            b.url ? <a key={b.label} href={b.url} target="_blank" rel="noreferrer">{b.label}</a> : <span key={b.label}>{b.label}</span>,
          )}
        </span>
      )}
      <time className="ss-bubble-time" dateTime={message.at} title={formatFull(message.at)}>{formatClock(message.at)}</time>
    </div>
  );
}

function DataPanel({ detail }: { detail: SalesConversationDetail }) {
  const { lead, conversation, sales, payments, brief } = detail;
  return (
    <aside className="ss-data" aria-label="Dados do lead">
      <h3>Lead</h3>
      <dl>
        <dt>Etapa</dt><dd>{STAGE_LABELS[lead.stage] ?? lead.stage}</dd>
        <dt>Telefone</dt><dd>{conversation.waPhone}</dd>
        {lead.neighborhood && <><dt>Bairro</dt><dd>{lead.neighborhood}</dd></>}
        <dt>Código</dt><dd className="font-mono">{lead.code}</dd>
        <dt>Desde</dt><dd>{formatFull(conversation.createdAt)}</dd>
        {conversation.handoff && <><dt>Passou para você</dt><dd>{conversation.handoff.reason} · {formatFull(conversation.handoff.at)}</dd></>}
      </dl>
      <h3>Vendas</h3>
      {sales.length ? (
        <ul>
          {sales.map((s) => (
            <li key={s.id}>
              {PRODUCT_NAMES[s.product] ?? s.product}: {formatBrl(s.listPriceCents - s.discountCents)}
              {s.discountCents > 0 && <span className="nw-note"> (desconto de {formatBrl(s.discountCents)})</span>}
              <span className="nw-note"> · {s.paidAt ? `pago em ${formatFull(s.paidAt)}` : 'não pago'}</span>
            </li>
          ))}
        </ul>
      ) : <p className="nw-note">Nenhuma venda.</p>}
      <h3>Pagamentos</h3>
      {payments.length ? (
        <ul>
          {payments.map((p) => (
            <li key={p.id}>
              {formatBrl(p.chargedAmountCents)} no {METHOD_LABELS[p.method] ?? p.method}
              {p.installments > 1 && ` em ${p.installments}x`}
              <span className="nw-note"> · {PAYMENT_STATUS[p.status] ?? p.status} · {formatFull(p.createdAt)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="nw-note">Nenhum pagamento.</p>}
      {brief && Object.keys(brief).length > 0 && (
        <>
          <h3>Dados para o site</h3>
          <dl>
            {Object.entries(brief).map(([key, value]) => <div key={key} className="contents"><dt>{key}</dt><dd>{value}</dd></div>)}
          </dl>
        </>
      )}
    </aside>
  );
}

function Thread({ id, onChanged }: { id: string; onChanged(): void }) {
  const [detail, setDetail] = useState<SalesConversationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showData, setShowData] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lastMessage = useRef<string | null>(null);

  useEffect(() => { setDetail(null); setError(null); lastMessage.current = null; }, [id]);

  const load = useCallback(() => {
    api.salesConversation(id).then((d) => { setDetail(d); setError(null); }).catch((e: Error) => setError(e.message));
  }, [id]);
  usePolling(load, POLL_MS);

  // Scroll to the newest message when the conversation opens or a new one arrives.
  useEffect(() => {
    const newest = detail?.messages[detail.messages.length - 1]?.id ?? null;
    if (newest !== lastMessage.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    lastMessage.current = newest;
  }, [detail]);

  async function toggleBot() {
    if (!detail || busy) return;
    setBusy(true);
    setError(null);
    try {
      setDetail(await (detail.conversation.botPaused ? api.resumeSalesBot(id) : api.pauseSalesBot(id)));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const now = new Date();
  if (!detail) return error ? <p role="alert" className="ss-empty">{error}</p> : <LoadingRows label="Carregando conversa" />;
  const { lead, conversation } = detail;

  return (
    <div className="ss-thread-inner">
      <header className="ss-thread-head">
        <Link to="/vendas" className="nw-control ss-back" aria-label="Voltar para a lista"><ArrowLeft className="size-4" aria-hidden /></Link>
        <Avatar name={lead.businessName} seed={lead.id} />
        <div className="min-w-0 flex-1">
          <h2 className="ss-thread-name">{lead.businessName}</h2>
          <p className="nw-note">{STAGE_LABELS[lead.stage] ?? lead.stage} · {conversation.waPhone}{conversation.botPaused ? ' · bot pausado' : ''}</p>
        </div>
        <div className="nw-switches">
          {lead.demoUrl && <a className="nw-control" href={lead.demoUrl} target="_blank" rel="noreferrer"><ExternalLink className="size-4" aria-hidden /> Abrir prévia</a>}
          <button type="button" className="nw-control" disabled={busy} onClick={toggleBot}>
            {conversation.botPaused ? <><Play className="size-4" aria-hidden /> Retomar bot</> : <><Pause className="size-4" aria-hidden /> Pausar bot</>}
          </button>
          <button type="button" className="nw-control" aria-pressed={showData} onClick={() => setShowData((v) => !v)}><Info className="size-4" aria-hidden /> Dados</button>
        </div>
      </header>
      {error && <p role="alert" className="ss-error">{error}</p>}
      <div className="ss-thread-body">
        <div className="ss-messages" ref={scroller} aria-label={`Mensagens com ${lead.businessName}`} tabIndex={0}>
          {detail.messages.length === 0 && <p className="nw-note ss-empty">Nenhuma mensagem ainda.</p>}
          {groupByDay(detail.messages, now).map((group) => (
            <section key={group.day} aria-label={group.label}>
              <p className="ss-day"><span>{group.label}</span></p>
              {group.messages.map((m) => <Bubble key={m.id} message={m} />)}
            </section>
          ))}
        </div>
        {showData && <DataPanel detail={detail} />}
      </div>
      <footer className="ss-footer">
        {detail.windowOpen ? (
          <p>
            Para responder, use o painel do site-sales:{' '}
            <a className="nw-link" href={detail.adminUrl} target="_blank" rel="noreferrer">Responder no painel do site-sales <ExternalLink className="inline size-3.5" aria-hidden /></a>
          </p>
        ) : (
          <p className="nw-note">A janela de 24 horas do WhatsApp está fechada. Só dá para mandar um template até o cliente escrever de novo.</p>
        )}
      </footer>
    </div>
  );
}

export function SiteSalesView() {
  const { id } = useParams<{ id: string }>();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<SalesConversationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(() => {
    api.salesConversations(filter, debounced).then((list) => { setItems(list); setError(null); }).catch((e: Error) => setError(e.message));
  }, [filter, debounced]);
  usePolling(load, POLL_MS);

  const waiting = useMemo(() => items?.filter((c) => c.botPaused).length ?? 0, [items]);
  const now = new Date();

  return (
    <div className="nw-page ss-page">
      <header className="nw-heading">
        <div>
          <h1>Vendas</h1>
          <p className="nw-note">Conversas do bot do piloto site-sales com as barbearias.</p>
        </div>
        <a className="nw-control" href={SITE_SALES_ADMIN} target="_blank" rel="noreferrer"><ExternalLink className="size-4" aria-hidden /> Outras abas no site-sales</a>
      </header>
      <div className={`ss-layout ${id ? 'ss-layout--open' : ''}`}>
        <section className="nw-card ss-side" aria-label="Lista de conversas">
          <label className="ss-search">
            <Search className="size-4" aria-hidden />
            <span className="sr-only">Pesquisar nome ou telefone</span>
            <input type="search" className="nw-field" placeholder="Pesquisar nome ou telefone" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="nw-switches" role="group" aria-label="Filtro">
            <button type="button" className="nw-control" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todas</button>
            <button type="button" className="nw-control" aria-pressed={filter === 'waiting'} onClick={() => setFilter('waiting')}>
              Aguardando você{filter === 'all' && waiting > 0 ? ` (${waiting})` : ''}
            </button>
          </div>
          {error && <p role="alert" className="ss-error">{error}</p>}
          {items ? <ConversationList items={items} selected={id} now={now} /> : !error && <LoadingRows label="Carregando conversas" />}
        </section>
        <section className="nw-card ss-thread" aria-label="Conversa">
          {id ? <Thread key={id} id={id} onChanged={load} /> : <p className="nw-note ss-empty">Escolha uma conversa na lista.</p>}
        </section>
      </div>
    </div>
  );
}
