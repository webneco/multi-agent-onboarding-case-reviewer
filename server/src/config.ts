import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const config = {
  port: Number(process.env.PORT ?? 4200),
  dbPath: process.env.DB_PATH ?? path.resolve(here, '../data/reviewer.db'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 60),
  /** Business date used for expiry checks. Defaults to today; fixed in the samples' narrative to 2026-12-11. */
  asOf: process.env.AS_OF_DATE ?? new Date().toISOString().slice(0, 10),
  maxAttempts: Number(process.env.AGENT_MAX_ATTEMPTS ?? 3),
  attemptTimeoutMs: Number(process.env.AGENT_TIMEOUT_MS ?? 3000),
  backoffMs: Number(process.env.AGENT_BACKOFF_MS ?? 150),
  runBudgetMs: Number(process.env.RUN_BUDGET_MS ?? 20000),
  /** Lets the UI inject agent failures to demonstrate retries and fail-safe behaviour. Turn off in production. */
  allowFaults: (process.env.ALLOW_FAULT_INJECTION ?? 'true') === 'true',
  explainer: (process.env.EXPLAINER ?? 'template') as 'template' | 'llm',
  llm: { apiKey: process.env.LLM_API_KEY ?? '', baseUrl: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1', model: process.env.LLM_MODEL ?? 'gpt-4o-mini', timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 2500) },
};
