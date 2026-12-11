import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
/**
 * Repository root. npm workspaces run the server with cwd = server/, so neither the .env file nor relative
 * paths may depend on the current directory.
 */
export const REPO_ROOT = path.resolve(here, '../..');

/** An empty value (`AS_OF_DATE=`) means "not set", not "the empty string". */
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const int = (min: number, max: number, fallback: number) => z.preprocess(blank, z.coerce.number().int().min(min).max(max).default(fallback));
const text = (fallback: string) => z.preprocess(blank, z.string().default(fallback));
const isCalendarDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const EnvSchema = z.object({
  PORT: int(1, 65535, 4200),
  DB_PATH: z.preprocess(blank, z.string().optional()),
  CORS_ORIGIN: text('http://localhost:5173'),
  RATE_LIMIT_PER_MINUTE: int(1, 100_000, 60),
  AS_OF_DATE: z.preprocess(blank, z.string().refine(isCalendarDate, 'must be a real date in YYYY-MM-DD form').optional()),
  AGENT_MAX_ATTEMPTS: int(1, 10, 3),
  AGENT_TIMEOUT_MS: int(1, 600_000, 3000),
  AGENT_BACKOFF_MS: int(0, 60_000, 150),
  RUN_BUDGET_MS: int(1, 3_600_000, 20_000),
  ALLOW_FAULT_INJECTION: z.preprocess(blank, z.enum(['true', 'false']).default('true')),
  EXPLAINER: z.preprocess(blank, z.enum(['template', 'llm']).default('template')),
  LLM_API_KEY: text(''),
  LLM_BASE_URL: text('https://api.openai.com/v1'),
  LLM_MODEL: text('gpt-4o-mini'),
  LLM_TIMEOUT_MS: int(1, 600_000, 2500),
});

/** Parses and validates configuration. Invalid values stop start-up with a message naming the variable. */
export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  const e = parsed.data;
  return {
    port: e.PORT,
    dbPath: e.DB_PATH === ':memory:' ? e.DB_PATH : path.resolve(REPO_ROOT, e.DB_PATH ?? 'server/data/reviewer.db'),
    corsOrigin: e.CORS_ORIGIN,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
    /** Fixed business date for expiry checks, or undefined to use today's UTC date, evaluated per run. */
    asOfOverride: e.AS_OF_DATE,
    maxAttempts: e.AGENT_MAX_ATTEMPTS,
    attemptTimeoutMs: e.AGENT_TIMEOUT_MS,
    backoffMs: e.AGENT_BACKOFF_MS,
    runBudgetMs: e.RUN_BUDGET_MS,
    /** Lets the UI inject agent failures to demonstrate retries and fail-safe behaviour. Turn off in production. */
    allowFaults: e.ALLOW_FAULT_INJECTION === 'true',
    explainer: e.EXPLAINER,
    llm: { apiKey: e.LLM_API_KEY, baseUrl: e.LLM_BASE_URL, model: e.LLM_MODEL, timeoutMs: e.LLM_TIMEOUT_MS },
  };
}
export type AppConfig = ReturnType<typeof loadConfig>;

loadDotenv({ path: path.join(REPO_ROOT, '.env') });
export const config = loadConfig(process.env);

/** Business date for a run: AS_OF_DATE when set, otherwise today's UTC date at the time of the run (not at start-up). */
export const businessDate = (cfg: Pick<AppConfig, 'asOfOverride'> = config, now: Date = new Date()): string => cfg.asOfOverride ?? now.toISOString().slice(0, 10);
