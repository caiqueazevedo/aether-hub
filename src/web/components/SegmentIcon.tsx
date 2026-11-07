import { Bot, Briefcase, Code, Database, Folder, FolderOpen, Gamepad2, Globe, Shield } from 'lucide-react';
import type { SegmentIcon as IconName } from '../../shared/types';
import { Brain, FlaskConical, Rocket, Sparkles, type IconComponent } from './glyphs';

// Explicit imports keep the bundle to these icons; a new one is a line here
// and a name in SEGMENT_ICONS (validated by the server).
export const ICONS: Record<IconName, IconComponent> = {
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

const HEX_SIZE = { sm: { hex: 'h-8', icon: 'size-4' }, md: { hex: 'h-11', icon: 'size-5' } } as const;

/**
 * A stroke icon in the glowing hex tile. `active` lights the edge (something is
 * working); `signal` is the cyan edge of Claude Code agents.
 */
export function HexIcon({
  icon: Icon,
  size = 'md',
  active = false,
  tone = 'accent',
}: {
  icon: IconComponent;
  size?: keyof typeof HEX_SIZE;
  active?: boolean;
  tone?: 'accent' | 'signal';
}) {
  const d = HEX_SIZE[size];
  return (
    <span className={`hex ${d.hex} ${active ? 'hex-working' : tone === 'signal' ? 'hex-signal' : ''}`}>
      <Icon className={`${d.icon} text-white/80`} strokeWidth={2} aria-hidden />
    </span>
  );
}

/** A segment's icon in the hex tile; `null` is the "Sem segmento" pseudo-segment. */
export function SegmentIcon({ icon, size = 'md', active = false }: { icon: IconName | null; size?: 'sm' | 'md'; active?: boolean }) {
  return <HexIcon icon={icon ? ICONS[icon] : FolderOpen} size={size} active={active} />;
}
