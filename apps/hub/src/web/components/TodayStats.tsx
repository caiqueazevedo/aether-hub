import { formatCost } from '../lib/format';

/** Today's numbers: runs, failures (red when any) and cost. */
export function TodayStats({ today }: { today: { runs: number; failures: number; costUsd: number } }) {
  return (
    <dl className="flex gap-5">
      <div>
        <dt className="eyebrow">Hoje</dt>
        <dd className="meta text-white/80">{today.runs} runs</dd>
      </div>
      <div>
        <dt className="eyebrow">Falhas</dt>
        <dd className={`meta ${today.failures ? 'text-err' : 'text-white/80'}`}>{today.failures}</dd>
      </div>
      <div>
        <dt className="eyebrow">Custo</dt>
        <dd className="meta text-white/80">{formatCost(today.costUsd)}</dd>
      </div>
    </dl>
  );
}
