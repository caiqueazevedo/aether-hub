import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import type { RequestMessage } from '../../shared/types';
import { DesignRef } from '../components/DesignRef';
import { useRequestDetail } from '../hooks/backlog';
import { api } from '../lib/api';
import { AREA_LABEL, AUTHOR, REQUEST_STATUS } from '../lib/backlog';
import { formatAgo, formatShortTime } from '../lib/format';

const OPEN = new Set(['new', 'refining', 'needs_input']);

function Message({ message }: { message: RequestMessage }) {
  const mine = message.author === 'owner';
  const question = message.kind === 'question';
  return (
    <li className={`flex flex-col gap-1 rounded-[9px] border px-4 py-3 ${mine ? 'border-acc-40 bg-acc-faint' : 'border-white/10 bg-white/[0.03]'}`}>
      <p className="meta flex flex-wrap gap-x-2">
        <span className="text-white/80">{AUTHOR[message.author]}</span>
        {question && <span>pergunta</span>}
        <span>{formatShortTime(message.at)}</span>
      </p>
      <p className="whitespace-pre-wrap break-words text-sm text-white/80">{message.text}</p>
    </li>
  );
}

function AnswerForm({ id, question, onAnswered }: { id: string; question: string; onAnswered(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return setError('Escreva a resposta.');
    setBusy(true);
    setError(null);
    try {
      await api.answer(id, text.trim());
      setText('');
      onAnswered();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="glass flex flex-col gap-3 border-acc-40 p-5" aria-label="Responder à equipe">
      <p className="eyebrow">A equipe precisa de você</p>
      <p className="whitespace-pre-wrap text-white">{question}</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        aria-label="Sua resposta"
        placeholder="Sua resposta"
        className="resize-y rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none placeholder:text-white/30 focus:border-acc-40"
      />
      {error && (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      )}
      <div>
        <button type="submit" disabled={busy} className="rounded-[9px] border border-acc-40 bg-acc-faint px-4 py-2 text-sm text-white disabled:opacity-40">
          Responder
        </button>
      </div>
    </form>
  );
}

export function RequestView() {
  const { id = '' } = useParams();
  const { data, error, loading, reload } = useRequestDetail(id);
  const [cancelError, setCancelError] = useState<string | null>(null);

  async function cancel() {
    if (!window.confirm('Cancelar este pedido? A equipe para de trabalhar nele.')) return;
    try {
      await api.cancelRequest(id);
      reload();
    } catch (err) {
      setCancelError((err as Error).message);
    }
  }

  const back = (
    <Link to="/backlog" className="meta inline-flex items-center gap-1.5 hover:text-white">
      <ArrowLeft className="size-3.5" strokeWidth={2} aria-hidden /> Backlog
    </Link>
  );

  if (loading) return <p className="meta">carregando…</p>;
  if (error || !data)
    return (
      <div className="flex flex-col gap-4">
        {back}
        <p className="glass px-4 py-3 text-err">{error ?? 'Pedido não encontrado'}</p>
      </div>
    );

  const { request, messages, tasks } = data;
  const status = REQUEST_STATUS[request.status];

  return (
    <div className="flex flex-col gap-6">
      {back}
      <div>
        <p className="meta">
          {request.id} · {request.project} · prioridade {request.priority} · {formatAgo(request.createdAt)}
        </p>
        <h1 className="mt-1 break-words text-3xl font-bold tracking-[-0.015em]">{request.title}</h1>
        <p className={`meta mt-1 ${status.cls}`}>{status.label}</p>
      </div>

      {request.status === 'needs_input' && request.question && <AnswerForm id={request.id} question={request.question} onAnswered={reload} />}
      {request.status === 'failed' && request.failure && <p className="glass px-4 py-3 text-err">{request.failure}</p>}

      <section className="glass flex flex-col gap-2 p-5" aria-label="Pedido">
        <p className="eyebrow">Pedido</p>
        <p className="whitespace-pre-wrap break-words text-sm text-white/80">{request.brief || <span className="meta">Sem detalhes.</span>}</p>
        {request.design.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="eyebrow">Design</p>
            <ul className="flex flex-col gap-1" aria-label="Design do pedido">
              {request.design.map((ref) => (
                <li key={ref} className="min-w-0">
                  <DesignRef value={ref} />
                </li>
              ))}
            </ul>
            {request.designViewports.length > 0 && <p className="meta">larguras: {request.designViewports.join(', ')}</p>}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-label="Conversa">
        <p className="eyebrow">Conversa</p>
        {messages.length === 0 ? (
          <p className="meta">{request.status === 'new' ? 'A equipe ainda não pegou este pedido.' : 'Nada dito ainda.'}</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {messages.map((m) => (
              <Message key={m.id} message={m} />
            ))}
          </ol>
        )}
      </section>

      {tasks.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Tarefas criadas">
          <p className="eyebrow">Tarefas no quadro</p>
          <ul className="flex flex-col gap-2">
            {tasks.map((t) => (
              <li key={t.id}>
                <Link to={`/board#${t.id}`} className="glass flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 hover:border-white/25">
                  <span className="meta">{t.id}</span>
                  <span className="min-w-0 flex-1 break-words">{t.title}</span>
                  <span className="meta">{t.areas.map((a) => AREA_LABEL[a] ?? a).join(' + ')}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {OPEN.has(request.status) && (
        <div className="flex flex-col gap-2">
          {cancelError && (
            <p role="alert" className="text-sm text-err">
              {cancelError}
            </p>
          )}
          <button
            type="button"
            onClick={() => void cancel()}
            className="self-start rounded-[9px] border border-white/10 px-3 py-2 text-sm text-err hover:border-err/40"
          >
            Cancelar pedido
          </button>
        </div>
      )}
    </div>
  );
}
