import type { ReactNode } from 'react';

/** Glass panel, centred: one plain sentence and a mono hint of what to do next. */
export function EmptyState({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="glass px-6 py-12 text-center">
      <p className="text-lg text-white/80">{title}</p>
      {hint && <p className="meta mt-1">{hint}</p>}
    </div>
  );
}
