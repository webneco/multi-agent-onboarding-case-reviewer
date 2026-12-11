import type { AgentOutput, AutonomyMode, Disposition, RecommendationOutput, StepRecord } from '@reviewer/shared';

export const AUTO_APPROVE_MIN_CONFIDENCE = 0.9;

const SPECIALISTS = ['completeness', 'identity', 'risk'] as const;

/**
 * Deterministic gate between "AI recommends" and "something happens".
 * Mode 1 human_approval_required: every case goes to a human.
 * Mode 2 exception_only: only a clean approval is automatic; everything else is an exception for a human.
 * Reject and refer are never automatic in either mode.
 *
 * "Clean" is checked here against the specialists' own validated outputs, not only against the
 * recommendation, so a bug or a generous rule in the recommendation agent cannot by itself open an account:
 * complete document pack, every identity check a full match (no variance, mismatch or unchecked field),
 * no risk factor at all, and every specialist at or above the confidence threshold.
 * Rationale strings carry codes and counts only, never names or addresses, because they are written to the audit trail.
 */
export function evaluatePolicy(mode: AutonomyMode, rec: RecommendationOutput, steps: StepRecord[]): Disposition {
  if (mode === 'human_approval_required') return { route: 'human', rationale: ['Autonomy mode requires a human to approve every case.'] };

  const blockers: string[] = [];
  if (rec.decision !== 'approve') blockers.push(`Recommendation is "${rec.decision}"; only approvals can be automatic.`);
  if (rec.confidence < AUTO_APPROVE_MIN_CONFIDENCE) blockers.push(`Confidence ${rec.confidence} is below the automatic threshold ${AUTO_APPROVE_MIN_CONFIDENCE}.`);
  if (rec.conditions.length > 0) blockers.push('The recommendation carries conditions that need a person.');
  if (rec.degraded) blockers.push('The automated analysis was degraded (an agent failed).');
  const failed = steps.filter((s) => s.agent !== 'recommendation' && s.status !== 'succeeded');
  if (failed.length) blockers.push(`Agents not succeeded: ${failed.map((s) => s.agent).join(', ')}.`);

  const outputs = new Map<string, AgentOutput>();
  for (const id of SPECIALISTS) {
    const output = steps.find((s) => s.agent === id && s.status === 'succeeded')?.output;
    if (output) outputs.set(id, output);
    else if (!failed.some((s) => s.agent === id)) blockers.push(`No validated ${id} result is available.`);
  }
  for (const o of outputs.values()) {
    if (o.confidence < AUTO_APPROVE_MIN_CONFIDENCE) blockers.push(`The ${o.agent} agent's confidence ${o.confidence} is below the automatic threshold ${AUTO_APPROVE_MIN_CONFIDENCE}.`);
    if (o.agent === 'completeness' && o.status !== 'complete') blockers.push('The document pack is not complete.');
    if (o.agent === 'identity') {
      const notMatched = o.checks.filter((c) => c.status !== 'match');
      if (notMatched.length) blockers.push(`${notMatched.length} identity check(s) are not a full match (${[...new Set(notMatched.map((c) => c.status))].join(', ')}).`);
    }
    if (o.agent === 'risk' && (o.hardStop || o.level !== 'low' || o.factors.length > 0)) blockers.push(`Risk is not clean: level ${o.level}, factors ${o.factors.map((f) => f.code).join(', ') || 'none'}.`);
  }

  return blockers.length === 0
    ? { route: 'auto', rationale: ['Clean approval: all agents succeeded with high confidence, documents complete, every identity check matched, no risk factors, no conditions.'] }
    : { route: 'human', rationale: blockers };
}
