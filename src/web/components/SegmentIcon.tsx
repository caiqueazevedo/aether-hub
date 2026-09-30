import {
  Bot,
  Brain,
  Briefcase,
  Code,
  Database,
  FlaskConical,
  Folder,
  FolderOpen,
  Gamepad2,
  Globe,
  Rocket,
  Shield,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { SegmentIcon as IconName } from '../../shared/types';

// Explicit imports keep the bundle to these icons; a new one is a line here
// and a name in SEGMENT_ICONS (validated by the server).
export const ICONS: Record<IconName, LucideIcon> = {
  folder: Folder,
  'gamepad-2': Gamepad2,
  bot: Bot,
  briefcase: Briefcase,
  code: Code,
  sparkles: Sparkles,
  shield: Shield,
  database: Database,
  rocket: Rocket,
  'flask-conical': FlaskConical,
  brain: Brain,
  globe: Globe,
};

/** Stroke icon in the bordered tile used across the hub; `null` is the "Sem segmento" pseudo-segment. */
export function SegmentIcon({ icon, size = 'md' }: { icon: IconName | null; size?: 'sm' | 'md' }) {
  const Icon = icon ? ICONS[icon] : FolderOpen;
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-[9px] border border-white/10 ${size === 'md' ? 'p-2' : 'p-1.5'}`}>
      <Icon className={`${size === 'md' ? 'size-5' : 'size-4'} text-white/80`} strokeWidth={2} aria-hidden />
    </span>
  );
}
