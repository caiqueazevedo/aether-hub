import {
  Bot,
  Cloud,
  Eye,
  FileText,
  GitBranch,
  LayoutTemplate,
  ListChecks,
  Radio,
  Search,
  Server,
  Terminal,
  Workflow,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { AGENT_ICONS, type AgentIcon, type AgentSummary } from '../../shared/types';
import { api } from '../lib/api';
import type { IconComponent } from './glyphs';
import { ICONS } from './SegmentIcon';

export const AGENT_ICON_COMPONENTS: Record<AgentIcon, IconComponent> = {
  ...ICONS,
  terminal: Terminal,
  wrench: Wrench,
  search: Search,
  server: Server,
  cloud: Cloud,
  'layout-template': LayoutTemplate,
  'list-checks': ListChecks,
  'file-text': FileText,
  eye: Eye,
  'git-branch': GitBranch,
  radio: Radio,
  workflow: Workflow,
};

const LABELS: Record<AgentIcon, string> = {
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
  terminal: 'Terminal',
  wrench: 'Ferramenta',
  search: 'Busca',
  server: 'Servidor',
  cloud: 'Nuvem',
  'layout-template': 'Interface',
  'list-checks': 'Tarefas',
  'file-text': 'Documento',
  eye: 'Olho',
  'git-branch': 'Branch',
  radio: 'Sinal',
  workflow: 'Fluxo',
};

/** The agent's chosen icon, or its kind's. */
export function iconOf(agent: Pick<AgentSummary, 'icon' | 'kind'>): IconComponent {
  if (agent.icon) return AGENT_ICON_COMPONENTS[agent.icon];
  return agent.kind === 'claude-code' ? Terminal : Bot;
}

const DEFAULT = '';

/** Picks the agent's icon in the graph. Optimistic, snapping back if refused. */
export function IconPicker({ agent, onChange }: { agent: AgentSummary; onChange(a: AgentSummary): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function set(value: string) {
    const icon = value === DEFAULT ? null : (value as AgentIcon);
    const before = agent;
    onChange({ ...agent, icon });
    setBusy(true);
    setError(null);
    try {
      onChange(await api.setIcon(agent.slug, icon));
    } catch (err) {
      onChange(before);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="inline-flex items-center gap-2 text-sm text-white/60">
        Ícone
        <select
          value={agent.icon ?? DEFAULT}
          onChange={(e) => void set(e.target.value)}
          disabled={busy}
          className="rounded-[9px] border border-white/10 bg-black px-2 py-1 text-sm text-white/90 outline-none focus:border-acc-40 disabled:opacity-50"
        >
          <option value={DEFAULT}>Padrão ({agent.kind === 'claude-code' ? 'Terminal' : 'Robô'})</option>
          {AGENT_ICONS.map((name) => (
            <option key={name} value={name}>
              {LABELS[name]}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert" className="text-xs text-err">
          Não foi possível mudar o ícone: {error}
        </p>
      )}
    </div>
  );
}
