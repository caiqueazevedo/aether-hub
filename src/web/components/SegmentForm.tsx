import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { SEGMENT_ICONS, type Segment, type SegmentIcon as IconName } from '../../shared/types';
import { useToast } from '../hooks/toasts';
import { api } from '../lib/api';
import { ICONS } from './SegmentIcon';

const ICON_LABELS: Record<IconName, string> = {
  folder: 'Pasta',
  'gamepad-2': 'Jogo',
  bot: 'Robô',
  briefcase: 'Trabalho',
  code: 'Código',
  sparkles: 'Brilho',
  shield: 'Escudo',
  database: 'Dados',
  rocket: 'Foguete',
  'flask-conical': 'Laboratório',
  brain: 'Cérebro',
  globe: 'Globo',
};

interface Props {
  /** Absent: create a new segment. Present: edit it (and offer delete). */
  segment?: Segment;
  /** How many agents a delete would send to "Sem segmento" — said in the confirmation. */
  agentCount?: number;
  onDone(result: { saved?: Segment; deleted?: boolean }): void;
  onCancel(): void;
}

/**
 * Inline card rather than a modal: jsdom has no <dialog>, and a glass card in
 * the flow keeps the page readable on a phone.
 */
export function SegmentForm({ segment, agentCount = 0, onDone, onCancel }: Props) {
  const [name, setName] = useState(segment?.name ?? '');
  const [description, setDescription] = useState(segment?.description ?? '');
  const [icon, setIcon] = useState<IconName>(segment?.icon ?? 'folder');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError('Dê um nome ao segmento.');
    setBusy(true);
    setError(null);
    try {
      const saved = segment
        ? await api.updateSegment(segment.slug, { name: name.trim(), description: description.trim(), icon })
        : await api.createSegment({ name: name.trim(), description: description.trim(), icon });
      toast(
        segment
          ? { tone: 'success', title: 'Salvo', subject: `Segmento ${saved.name}` }
          : { tone: 'success', title: 'Criado', subject: `Segmento ${saved.name}`, detail: 'mova agentes para ele pela página de cada um' },
      );
      onDone({ saved });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function remove() {
    if (!segment) return;
    const what = agentCount === 1 ? '1 agente vai' : `${agentCount} agentes vão`;
    if (!window.confirm(`Apagar o segmento "${segment.name}"? ${agentCount ? `${what} para "Sem segmento".` : 'Ele está vazio.'} Nenhum agente é apagado.`)) return;
    setBusy(true);
    try {
      await api.deleteSegment(segment.slug);
      toast({ tone: 'info', title: 'Apagado', subject: `Segmento ${segment.name}`, detail: 'os agentes foram para sem segmento' });
      onDone({ deleted: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="glass flex flex-col gap-4 p-5" aria-label={segment ? 'Editar segmento' : 'Novo segmento'}>
      <p className="eyebrow">{segment ? 'Editar segmento' : 'Novo segmento'}</p>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-white/60">Nome</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={40}
          autoFocus
          className="rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none focus:border-acc-40"
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-white/60">Descrição</span>
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={200}
          placeholder="Para que servem os agentes daqui"
          className="rounded-[9px] border border-white/10 bg-black/40 px-3 py-2 text-white outline-none placeholder:text-white/30 focus:border-acc-40"
        />
      </label>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm text-white/60">Ícone</legend>
        <div className="flex flex-wrap gap-1.5">
          {SEGMENT_ICONS.map((name) => {
            const Icon = ICONS[name];
            const selected = icon === name;
            return (
              <button
                key={name}
                type="button"
                onClick={() => setIcon(name)}
                aria-pressed={selected}
                aria-label={ICON_LABELS[name]}
                title={ICON_LABELS[name]}
                className={`rounded-[9px] border p-2 transition-colors ${selected ? 'border-acc-40 bg-acc-faint text-white' : 'border-white/10 text-white/60 hover:border-white/25 hover:text-white'}`}
              >
                <Icon className="size-4" strokeWidth={2} aria-hidden />
              </button>
            );
          })}
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy} className="rounded-[9px] border border-acc-40 bg-acc-faint px-4 py-2 text-sm text-white disabled:opacity-40">
          {segment ? 'Salvar' : 'Criar segmento'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className="rounded-[9px] border border-white/10 px-4 py-2 text-sm text-white/80 hover:bg-white/5">
          Cancelar
        </button>
        {segment && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy}
            className="ml-auto inline-flex items-center gap-1.5 rounded-[9px] border border-white/10 px-3 py-2 text-sm text-err hover:border-err/40"
          >
            <Trash2 className="size-4" strokeWidth={2} aria-hidden /> Apagar segmento
          </button>
        )}
      </div>
    </form>
  );
}
