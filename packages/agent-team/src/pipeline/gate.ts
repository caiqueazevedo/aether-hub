import type { Finding } from './reviewer.ts';
import type { VerifyResult } from './verifier.ts';

export type GateDecision =
  | { kind: 'deliver'; reason: string }
  | { kind: 'fix'; reason: string }
  | { kind: 'supervisor'; reason: string };

/** Severity from which a finding blocks delivery on its own. */
export const SEVERE = 4;
/** Severity that sends the call to the supervisor: worth a look, not a veto. */
export const MODERATE = 3;

export const severeCount = (findings: Finding[]) => findings.filter((f) => f.severity >= SEVERE).length;

/**
 * Process 14 in phase 1: a rule in code. The supervisor (Fable) is paid for
 * only in the grey zone — tests green, nothing severe, something moderate.
 * In phase 2 the Jev answers this same question in shadow mode.
 */
export function gate(verify: VerifyResult, findings: Finding[]): GateDecision {
  if (!verify.ok) return { kind: 'fix', reason: `verificacao falhou: ${verify.steps.filter((s) => !s.ok).map((s) => s.name).join(', ')}` };
  const severe = severeCount(findings);
  if (severe > 0) return { kind: 'fix', reason: `${severe} achado(s) com severidade >= ${SEVERE}` };
  const moderate = findings.filter((f) => f.severity === MODERATE).length;
  if (moderate > 0) return { kind: 'supervisor', reason: `testes verdes, ${moderate} achado(s) moderado(s)` };
  return { kind: 'deliver', reason: findings.length ? 'testes verdes, so achados menores' : 'testes verdes, sem achados' };
}
