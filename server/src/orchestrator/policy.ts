import type { AutonomyMode, Disposition, RecommendationOutput, StepRecord } from '@reviewer/shared';

export const AUTO_APPROVE_MIN_CONFIDENCE = 0.9;

/**
 * Deterministic gate between "AI recommends" and "something happens".
 * Mode 1 human_approval_required: every case goes to a human.
 * Mode 2 exception_only: only a clean approval is automatic; everything else is an exception for a human.
 * Reject and refer are never automatic in either mode.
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

  return blockers.length === 0
    ? { route: 'auto', rationale: ['Clean approval: all agents succeeded, confidence above threshold, no conditions.'] }
    : { route: 'human', rationale: blockers };
}
