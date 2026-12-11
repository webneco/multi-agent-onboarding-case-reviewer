import { createAgents } from '../src/agents/registry.js';
import { SAMPLE_CASES } from '../src/data/sampleCases.js';
import { Store } from '../src/db/store.js';
import { TemplateExplainer } from '../src/llm/explainer.js';
import { Supervisor, type SupervisorConfig } from '../src/orchestrator/supervisor.js';

export const AS_OF = '2026-12-11';
export const caseById = (id: string) => structuredClone(SAMPLE_CASES.find((c) => c.id === id)!);

export function setup(over: Partial<SupervisorConfig> = {}) {
  const store = new Store(':memory:');
  for (const c of SAMPLE_CASES) store.upsertCase(c, 'sample', '2026-12-11T00:00:00Z');
  const agents = createAgents(new TemplateExplainer());
  const cfg: SupervisorConfig = { maxAttempts: 3, attemptTimeoutMs: 100, backoffMs: 1, runBudgetMs: 2000, asOf: () => AS_OF, now: () => new Date('2026-12-11T09:00:00Z'), allowFaults: true, ...over };
  return { store, agents, supervisor: new Supervisor({ agents, store, cfg }), cfg };
}
