import { z } from 'zod';
import {
  CompletenessOutputSchema,
  IdentityOutputSchema,
  RecommendationOutputSchema,
  RiskOutputSchema,
  type AgentId,
  type RecommendationOutput,
} from '@reviewer/shared';
import type { Explainer } from '../llm/explainer.js';
import type { Agent } from './types.js';

export const RecommendationInputSchema = z.object({
  completeness: CompletenessOutputSchema.nullable(),
  identity: IdentityOutputSchema.nullable(),
  risk: RiskOutputSchema.nullable(),
  /** Agents that failed after all retries. A non-empty list forces a fail-safe referral. */
  failedAgents: z.array(z.enum(['completeness', 'identity', 'risk'])),
});
export type RecommendationInput = z.infer<typeof RecommendationInputSchema>;

/**
 * Goal: turn the specialists' typed findings into one advisory recommendation.
 * The decision comes from explicit, ordered rules (auditable and testable). The optional LLM only
 * writes the explanation text and cannot change the decision.
 */
export function createRecommendationAgent(explainer: Explainer): Agent<RecommendationInput, RecommendationOutput> {
  return {
    id: 'recommendation',
    name: 'Recommendation Agent',
    goal: 'Combine completeness, identity and risk results into approve, reject or refer, with reasons and conditions.',
    dependsOn: ['completeness', 'identity', 'risk'],
    inputSchema: RecommendationInputSchema,
    outputSchema: RecommendationOutputSchema,
    describe() {
      return { id: this.id, name: this.name, goal: this.goal, dependsOn: this.dependsOn, input: 'typed outputs of the three specialist agents plus the list of failed agents', output: 'decision, confidence, reasons, conditions, explanation (advisory only)' };
    },
    async run(input) {
      const reasons: RecommendationOutput['reasons'] = [];
      const conditions: string[] = [];
      const basedOn: AgentId[] = [];
      const { completeness: c, identity: i, risk: r } = input;
      if (c) basedOn.push('completeness');
      if (i) basedOn.push('identity');
      if (r) basedOn.push('risk');

      let decision: RecommendationOutput['decision'];
      let confidence = 0.95;
      const degraded = input.failedAgents.length > 0 || !c || !i || !r;

      if (degraded) {
        decision = 'refer';
        confidence = 0.4;
        for (const a of input.failedAgents) reasons.push({ agent: a, code: 'AGENT_FAILED', message: `The ${a} check could not be completed automatically.` });
        if (reasons.length === 0) reasons.push({ agent: 'recommendation', code: 'INCOMPLETE_ANALYSIS', message: 'One or more specialist results are unavailable.' });
      } else if (r.hardStop) {
        decision = 'reject';
        confidence = 0.97;
        reasons.push({ agent: 'risk', code: 'SANCTIONS_CONFIRMED', message: 'Confirmed sanctions match. Onboarding is prohibited.' });
        conditions.push('Compliance officer must confirm the match before the application is declined.');
      } else if (i.overall === 'inconsistent') {
        decision = 'refer';
        confidence = 0.85;
        for (const ch of i.checks.filter((x) => x.status === 'mismatch')) reasons.push({ agent: 'identity', code: 'IDENTITY_MISMATCH', message: `${ch.field}: "${ch.declared}" vs "${ch.observed}".` });
        conditions.push('Verify the discrepancies with the customer and original documents.');
      } else if (c.status === 'incomplete') {
        decision = 'refer';
        confidence = 0.88;
        for (const f of c.findings.filter((x) => x.severity !== 'info')) reasons.push({ agent: 'completeness', code: f.code, message: f.message });
        conditions.push('Request the missing or refreshed documents from the customer.');
      } else if (r.level === 'high' || r.level === 'critical' || r.findings.some((f) => f.severity === 'high')) {
        // A high-severity factor (potential sanctions match, PEP, high-risk jurisdiction) needs enhanced due
        // diligence whatever the total score: a single one of them is never an approval.
        decision = 'refer';
        confidence = 0.9;
        for (const f of r.factors) reasons.push({ agent: 'risk', code: f.code, message: `${f.description} (+${f.points})` });
        conditions.push('Enhanced due diligence required before any decision.');
      } else {
        decision = 'approve';
        if (i.overall === 'minor_variance') {
          confidence -= 0.15;
          conditions.push('Record the minor name or address variance in the customer file.');
          for (const ch of i.checks.filter((x) => x.status === 'variance')) reasons.push({ agent: 'identity', code: 'IDENTITY_VARIANCE', message: `${ch.field}: "${ch.declared}" vs "${ch.observed}".` });
        }
        if (r.level === 'medium') {
          confidence -= 0.1;
          conditions.push('Apply standard monitoring for medium risk customers.');
          for (const f of r.factors) reasons.push({ agent: 'risk', code: f.code, message: `${f.description} (+${f.points})` });
        }
        if (reasons.length === 0) reasons.push({ agent: 'recommendation', code: 'ALL_CLEAR', message: 'Documents complete, identity consistent and risk low.' });
      }

      const draft: RecommendationOutput = { agent: 'recommendation', decision, confidence: Math.round(Math.max(0.3, confidence) * 100) / 100, reasons, conditions, basedOn, degraded, explanation: '' };
      const explanation = await explainer.explain({ decision: draft.decision, confidence: draft.confidence, reasons: draft.reasons, conditions: draft.conditions, degraded: draft.degraded, risk: r ? { score: r.score, level: r.level } : null });
      return { ...draft, explanation };
    },
  };
}
