import { createApp } from './app.js';
import { createAgents } from './agents/registry.js';
import { businessDate, config } from './config.js';
import { SAMPLE_CASES } from './data/sampleCases.js';
import { Store } from './db/store.js';
import { LlmExplainer, TemplateExplainer } from './llm/explainer.js';
import { Supervisor } from './orchestrator/supervisor.js';

const store = new Store(config.dbPath);
const now = new Date().toISOString();
for (const c of SAMPLE_CASES) store.upsertCase(c, 'sample', now);

const explainer = config.explainer === 'llm' ? new LlmExplainer(config.llm) : new TemplateExplainer();
const agents = createAgents(explainer);
const supervisor = new Supervisor({
  agents,
  store,
  cfg: { maxAttempts: config.maxAttempts, attemptTimeoutMs: config.attemptTimeoutMs, backoffMs: config.backoffMs, runBudgetMs: config.runBudgetMs, asOf: () => businessDate(), now: () => new Date(), allowFaults: config.allowFaults },
});

createApp({ store, supervisor, agents }).listen(config.port, () => console.log(`API listening on http://localhost:${config.port} (explainer: ${explainer.name}, business date ${config.asOfOverride ?? `today (UTC), now ${businessDate()}`}, db ${config.dbPath})`));
