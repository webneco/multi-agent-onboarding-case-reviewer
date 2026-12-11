import type { Explainer } from '../llm/explainer.js';
import { completenessAgent } from './completeness.js';
import { identityAgent } from './identity.js';
import { createRecommendationAgent } from './recommendation.js';
import { riskAgent } from './risk.js';

export function createAgents(explainer: Explainer) {
  return { completeness: completenessAgent, identity: identityAgent, risk: riskAgent, recommendation: createRecommendationAgent(explainer) };
}
export type Agents = ReturnType<typeof createAgents>;
