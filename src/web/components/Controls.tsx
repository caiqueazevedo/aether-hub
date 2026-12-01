import { Eye, Pause, Play, Power } from 'lucide-react';
import { useState } from 'react';
import type { AgentSummary, DesiredState } from '../../shared/types';
import { useToast, type ToastInput } from '../hooks/toasts';
import { api } from '../lib/api';

const WATCH_ONLY = 'Subagentes do Claude Code rodam na sua máquina; o hub só observa.';

interface Props {
  agent: AgentSummary;
  onChange(agent: AgentSummary): void;
  compact?: boolean;
}

/** What the toast says after a state change; Desfazer goes back to where the agent was. */
function announce(agent: AgentSummary, state: DesiredState): Omit<ToastInput, 'action'> {
  const subject = { subject: agent.name, chips: ['runtime', agent.project].filter(Boolean) };
  if (state === 'online') return { tone: 'success', title: 'Iniciado', detail: 'liberado para aceitar trabalho', ...subject };
  if (state === 'paused') return { tone: 'success', title: 'Pausado', detail: 'termina o passo atual e não pega o próximo', ...subject };
  return {
    tone: 'info',
    title: 'Desligado',
    detail: agent.activeRun ? 'o run aberto foi marcado para cancelar' : 'não aceita trabalho até ser iniciado',
    ...subject,
  };
}

export function Controls({ agent, onChange, compact = false }: Props) {
  const [busy, setBusy] = useState<DesiredState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function set(state: DesiredState, undo = false) {
    if (!undo && state === 'off' && agent.activeRun && !window.confirm('Desligar cancela o trabalho em andamento. Continuar?')) return;
    const before = agent.desiredState;
    setBusy(state);
    setError(null);
    try {
      onChange(await api.setState(agent.slug, state));
      if (!undo) toast({ ...announce(agent, state), action: { label: 'Desfazer', run: () => void set(before, true) } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  // Disabled buttons with one of them "pressed" read as a state the agent is in;
  // for a watch-only agent that state is fiction, so say what it is instead.
  if (!agent.controllable) {
    return (
      <span title={WATCH_ONLY} className="inline-flex items-center gap-1.5 rounded-[9px] border border-white/10 px-2.5 py-1.5 text-sm text-white/60">
        <Eye className="size-4" strokeWidth={2} aria-hidden />
        {!compact && 'Só observação'}
        {compact && <span className="sr-only">Só observação</span>}
      </span>
    );
  }

  const buttons: { state: DesiredState; label: string; Icon: typeof Play; hint: string }[] = [
    { state: 'online', label: 'Iniciar', Icon: Play, hint: 'Libera o agente para aceitar trabalho' },
    { state: 'paused', label: 'Pausar', Icon: Pause, hint: 'Termina o passo atual e não pega o próximo' },
    { state: 'off', label: 'Desligar', Icon: Power, hint: 'Pausa e cancela o trabalho em andamento' },
  ];

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-1.5" role="group" aria-label="Controles do agente">
        {buttons.map(({ state, label, Icon, hint }) => {
          const current = agent.desiredState === state;
          const disabled = current || busy !== null;
          return (
            <button
              key={state}
              type="button"
              onClick={() => void set(state)}
              disabled={disabled}
              aria-pressed={current}
              title={hint}
              className={`inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-sm transition-colors
                ${current ? 'border-acc-40 bg-acc-faint text-white' : 'border-white/10 text-white/80 hover:border-white/25 hover:bg-white/5'}
                disabled:cursor-not-allowed ${current ? '' : 'disabled:opacity-40'}`}
            >
              <Icon className="size-4" strokeWidth={2} aria-hidden />
              {!compact && <span>{busy === state ? '…' : label}</span>}
              {compact && <span className="sr-only">{label}</span>}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-err">
          {error}
        </p>
      )}
    </div>
  );
}
