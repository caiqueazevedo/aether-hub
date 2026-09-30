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

const SIZE = {
  sm: { hex: 'h-8', icon: 'size-4' },
  md: { hex: 'h-11', icon: 'size-5' },
} as const;

/**
 * Stroke icon in a glowing hex tile; `active` brightens the edge while someone works.
 * `icon` is a segment icon name, `null` is the "Sem segmento" pseudo-segment, or any icon component.
 */
export function SegmentIcon({
  icon,
  size = 'md',
  tone = 'accent',
  active = false,
}: {
  icon: IconName | null | IconComponent;
  size?: keyof typeof SIZE;
  tone?: 'accent' | 'signal';
  active?: boolean;
}) {
  const Icon = icon === null ? FolderOpen : typeof icon === 'string' ? ICONS[icon] : icon;
  return (
    <span className={`ah-hex ${SIZE[size].hex} ${tone === 'signal' ? 'ah-hex--signal' : ''} ${active ? 'ah-hex--working' : ''}`}>
      <Icon className={`${SIZE[size].icon} text-white/80`} strokeWidth={2} aria-hidden />
    </span>
  );
}
