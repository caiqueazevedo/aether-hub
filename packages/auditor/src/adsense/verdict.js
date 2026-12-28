export const PROVISIONAL_CAP = 84;

export const BANDS = [
  { id: 'pronto', min: 85, label: 'Pronto para reenviar' },
  { id: 'reenvio-condicional', min: 75, label: 'Reenvio condicional, sem bloqueios duros' },
  { id: 'corrigir-primeiro', min: 60, label: 'Corrigir primeiro' },
  { id: 'nao-reenviar', min: 0, label: 'Não reenviar' }
];

export function bandFor(score) {
  return BANDS.find((band) => score >= band.min) ?? BANDS.at(-1);
}

export function computeVerdict({ criteria, vetoes, pendingReview }) {
  const scored = criteria.filter((criterion) => criterion.score !== null);
  const totalWeight = scored.reduce((sum, criterion) => sum + criterion.weight, 0);
  const raw = totalWeight ? Math.round(scored.reduce((sum, criterion) => sum + criterion.score * criterion.weight, 0) / totalWeight) : null;
  const notMeasured = [
    ...criteria.filter((criterion) => criterion.status === 'not_measured' || criterion.status === 'partial').flatMap((criterion) => {
      const missing = criterion.checks.filter((item) => item.source === 'skipped').map((item) => `${criterion.name}: ${item.title}`);
      return missing.length ? missing : [criterion.name];
    }),
    ...vetoes.filter((veto) => veto.status === 'not_measured').map((veto) => `Veto: ${veto.title}`)
  ];
  const provisional = notMeasured.length > 0;
  const score = raw === null ? null : provisional ? Math.min(raw, PROVISIONAL_CAP) : raw;
  const failed = vetoes.filter((veto) => veto.status === 'fail');
  const blocked = failed.length > 0;
  const band = score === null ? null : bandFor(score);
  const redistributed = criteria.filter((criterion) => criterion.score === null).reduce((sum, criterion) => sum + criterion.weight, 0);
  let status;
  let label;
  if (blocked) {
    status = 'bloqueado';
    label = `Bloqueado por ${failed.length} veto${failed.length > 1 ? 's' : ''}: não reenviar`;
  } else if (!band) {
    status = 'sem-nota';
    label = 'Sem nota: nada mensurável';
  } else {
    status = band.id;
    label = band.label;
    if (band.id === 'reenvio-condicional' || band.id === 'pronto') {
      if (pendingReview.length) label += `, depois da revisão humana de ${pendingReview.length} item(ns)`;
    }
  }
  return {
    score,
    rawScore: raw,
    provisional,
    cap: provisional ? PROVISIONAL_CAP : null,
    capped: provisional && raw !== null && raw > PROVISIONAL_CAP,
    notMeasured,
    redistributedWeight: redistributed,
    blocked,
    failedVetoes: failed.map((veto) => veto.id),
    band: band?.id ?? null,
    status,
    label,
    clean: !blocked && !pendingReview.length && !provisional
  };
}
