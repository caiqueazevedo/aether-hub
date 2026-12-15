import { useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { ChatDecision } from '../../shared/types';
import { IssueText } from './IssueReferences';
import './chat-decision-tabs.css';

export function ChatDecisionMessage({ item, onAnswer }: {
  item: ChatDecision;
  onAnswer(id: string, selection: number[]): Promise<void>;
}) {
  const label = useId();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<number[]>([]);
  const [saved, setSaved] = useState<number[] | null>(null);
  const [error, setError] = useState('');
  const selection = item.selection ?? saved;
  const answered = selection !== null;

  async function save(values: number[]) {
    if (answered || saving.current || !values.length) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await onAnswer(item.id, values);
      setSaved(values);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar. Tente novamente.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <div className="chat-inline-decision" role="group" aria-labelledby={label} aria-busy={busy} data-answered={answered}>
    {item.issue && <p className="nw-note">Decisão para <IssueText text={'#ISS-' + item.issue.id} /></p>}
    <p id={label} className="font-semibold"><IssueText text={item.question} /></p>
    {item.multiple && !answered && <p className="nw-note">Selecione as opções e confirme.</p>}
    <div className="chat-inline-options">
      {item.options.map((option, i) => {
        const selected = (selection ?? draft).includes(i);
        return <button key={i} type="button" className="nw-control chat-inline-option"
          aria-pressed={selected} aria-disabled={answered || busy} onClick={() => {
            if (answered || saving.current) return;
            if (!item.multiple) { void save([i]); return; }
            setDraft(current => current.includes(i) ? current.filter(n => n !== i) : [...current, i].sort((a, b) => a - b));
          }}>
          {selected && <Check className="size-4 shrink-0" aria-hidden />}
          {option}
        </button>;
      })}
    </div>
    {item.multiple && !answered && <button type="button" className="nw-control nw-primary"
      disabled={busy || !draft.length} onClick={() => void save(draft)}>Confirmar resposta</button>}
    <p role="status" className={answered ? 'text-ok text-sm' : 'nw-note'}>
      {answered ? 'Resposta salva' : busy ? 'Salvando…' : ''}
    </p>
    {error && !answered && <p role="alert" className="text-err text-sm">{error}</p>}
  </div>;
}
