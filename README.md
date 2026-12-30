<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/banner-dark.svg">
  <img src="docs/img/banner-light.svg" alt="Multi-Agent Onboarding Case Reviewer. Agents advise, and a policy gate decides who approves." width="100%">
</picture>

# Multi-Agent Onboarding Case Reviewer

A full-stack TypeScript application in which specialised agents review a **synthetic** banking onboarding case under a supervisor and produce an explained recommendation (approve, reject, or refer for manual review). A deterministic policy gate decides whether a human must approve it, and only an authorised executor can turn a recommendation into an action.

Stack: React + Vite (client), Node.js + Express (server), SQLite via better-sqlite3, Zod contracts shared by both sides, custom TypeScript orchestration, Vitest. It runs fully offline. An LLM is optional and only writes the explanation text.

## Quick start

Requires Node 20+.

```bash
npm install
cp .env.example .env          # optional, defaults work; read from the repository root
npm run dev                   # API on :4200, UI on http://localhost:5173
```

Production style, a single process serving the built UI:

```bash
npm run build && npm start    # http://localhost:4200
```

Tests and type checks:

```bash
npm test                      # 75 tests (agents, supervisor, policy, API, explainer, config)
npm run typecheck
```

The database file is created on first start and the six sample cases are seeded automatically (`server/src/data/sampleCases.ts`, schema in `server/src/db/schema.sql`). All data is invented.

## Using it

1. Select a sample case, or upload a case JSON file (use "Download the selected case as a template" to see the format).
2. Choose an autonomy mode:
   - **Human approval required**: agents recommend, a person approves every case.
   - **Human review only on exception**: a clean, high confidence approval executes automatically. Clean means the policy gate itself sees, in the specialists' validated outputs, a complete document pack, every identity check a full match (no variance, mismatch or unchecked field), no risk factor at all, and every agent at or above confidence 0.9. Rejects, referrals, conditional approvals, low confidence and degraded runs go to a person.
3. Optionally simulate a failure (agent error, invalid output, timeout, flaky agent) to see retries and fail-safe behaviour.
4. Read the workflow stages, per-agent findings, the recommendation with its basis, the policy decision, the human decision form, and the audit trail with its integrity status.

| Case | Scenario | Expected |
| --- | --- | --- |
| CASE-001 | Clean salaried individual | approve |
| CASE-002 | Date of birth and house number mismatch | refer |
| CASE-003 | Expired ID, missing proof of address | refer |
| CASE-004 | PEP, potential sanctions match, adverse media | refer, high risk |
| CASE-005 | Confirmed sanctions match | reject |
| CASE-006 | Company with a small registry name variance | approve with conditions (needs a human) |

## Architecture

```
client (React)  --HTTP/JSON-->  server (Express)
                                  |-- app.ts            validation, rate limit, error mapping
                                  |-- orchestrator/
                                  |     supervisor.ts   workflow state machine
                                  |     policy.ts       autonomy gate (pure function)
                                  |     executor.ts     the only place actions happen
                                  |-- agents/           four agents with typed contracts
                                  |-- llm/explainer.ts  template or LLM wording only
                                  `-- db/               SQLite store, hash-chained audit events
shared (Zod schemas and inferred types used by client and server)
```

- **Separation**: the client only talks to `/api/*`. Every request body is validated with the shared Zod schemas, and responses use a single `{ ok, data | error }` envelope.
- **Contracts**: `shared/src/index.ts` defines the case, each agent's output, the run state, the audit events and the API errors. Agent outputs are validated at runtime at the boundary, so a malformed output is treated as a failure rather than passed on.

## Agents and responsibilities

Each agent has an id, a goal, declared dependencies, an input schema, an output schema, and a `run` function. The supervisor sees them only through that contract.

| Agent | Goal | Input | Output |
| --- | --- | --- | --- |
| Document Completeness | Are the required documents present, unexpired, properly dated and recent? | document list, applicant type, as-of date | status, missing, expired, stale, invalid (future-dated or undated), findings |
| Identity Consistency | Does declared data agree with the ID, address proof and company registry, and is the applicant of eligible age? | declared details, extracted document fields, as-of date | per-field match, variance or mismatch, age check, findings |
| Risk Indicator | Explainable additive risk score | PEP flag, screening results, volume, income (a declared 0 is checked; a missing income for an earning customer is a factor), channel | score 0-100, level, hard stop, factors |
| Recommendation | Combine the three into a decision (ordered rules: degraded, hard stop, identity mismatch, incomplete pack, high risk or any high-severity risk factor such as PEP or a potential sanctions match, then approve) | the three outputs | approve, reject or refer, confidence, reasons, conditions, explanation |

The first three have no dependencies and run in parallel. Recommendation depends on all three. Name comparison tolerates initials and small typos (Levenshtein similarity) and reports "variance" rather than "mismatch" for near matches. Agents are rule-based so results are reproducible. The same contract lets an LLM-backed agent replace any of them.

## Workflow and orchestration

State machine per run: `RUNNING -> (AWAITING_APPROVAL | ESCALATED | COMPLETED | FAILED)`.

1. The supervisor creates a plan from agent dependencies and logs it.
2. Independent agents run in parallel. Each attempt has a timeout and up to `AGENT_MAX_ATTEMPTS` tries with backoff. Output is parsed against the agent's schema.
3. **Termination conditions**: bounded attempts per agent, a per-attempt timeout, an overall `RUN_BUDGET_MS`, and a fixed number of stages with no loops.
4. **Fail-safe**: if a specialist fails, the recommendation is forced to `refer` with `degraded: true`. A failure can never lead to an automatic approval. If the recommendation agent itself fails, the supervisor produces a refer with an explicit reason.
5. `policy.ts` produces a disposition (`auto` or `human`) with its rationale. It re-checks the specialists' outputs itself rather than trusting the recommendation's confidence alone.
6. If `human`, the run waits. A reviewer accepts or overrides (an override needs a note). The decision is recorded with the reviewer name.
7. `executor.ts` performs the action (open account, decline, request more information) and requires an authorisation object: either the automatic policy or a recorded human decision. Anything else throws.

Runs are persisted, so the final state, trace and audit trail can be reloaded.

## Separation of recommendation and action

Agents return advice only. They have no handle on the executor. The only path to `ActionExecutor` is the supervisor after the policy gate or a human decision. Reject and refer are never automatic in either mode. This is the main safety property and it is covered by tests. A confirmed sanctions match (risk hard stop) can never lead to `OPEN_ACCOUNT`: an override to approve is refused with 409 by the supervisor, and the executor independently refuses to open an account on a hard stop whoever authorises it.

## Auditability and explainability

- Every step appends an event (agent started, attempt failed, completed, recommendation produced, policy evaluated, human decision, action executed). Events store input hashes and summaries rather than raw personal data.
- Events are hash-chained (each commits to the previous hash) and SQLite triggers reject updates and deletes. The API recomputes the chain on read and the UI shows "verified" or "BROKEN". This is tamper-evident, not tamper-proof, since someone with file access could rewrite the whole chain.
- The recommendation lists reasons per agent. The explanation text is generated from the structured result. With `EXPLAINER=llm` the model only phrases it and its output cannot change the decision.

## Assumptions

- Synthetic data only. The "registry" and screening results are fields on the case, standing in for external services.
- The business date for expiry and staleness checks is `AS_OF_DATE` (default: today's UTC date, evaluated on each run). The samples are written for 2026-12-11, so set it in `.env` for deterministic demos.
- Amounts are in a single unspecified currency.
- Applicants must be 18 to 120 years old on the business date; anything else fails the identity agent's age check and is referred.
- Dates must be real calendar dates (validated on upload). A company applicant must include the `company` section with at least one director.
- Auto approval threshold is confidence 0.9, defined in `policy.ts`.

## Completed functionality

Case select, upload and template download; four agents with typed contracts; parallel supervisor with retries, timeouts and fail-safe referral; two autonomy modes; human accept or override; authorised action executor; hash-chained audit trail with verification; fault injection from the UI; explanation via template or optional LLM; REST API with validation and rate limiting; 75 automated tests.

## Known limitations

- Agents are deterministic rules. There is no OCR or document parsing. Extracted document fields are supplied in the case JSON.
- No authentication or roles. The reviewer name is self-declared text.
- Workflow runs in-process. A crash mid-run leaves a run in `RUNNING` with no resume.
- Fault injection is for demonstration (`ALLOW_FAULT_INJECTION=false` disables it).
- The UI has no automated browser test in the repo. It was checked manually and with a scripted headless run during development.
- SQLite and a single process, no horizontal scaling.
- Audit chain is not anchored outside the database.

## Security considerations

- Strict schema validation on every input, a 100 kb body limit, helmet headers, CORS restricted to a configured origin, rate limiting on `/api`.
- Ids are matched against a pattern before use, and all SQL is parameterised.
- Errors are mapped to coded responses. Stack traces and internals are not returned.
- Secrets come from environment variables and `.env` is git-ignored. The LLM key never reaches the client.
- Audit events avoid raw personal data. The LLM, when enabled, receives only the structured result, not the full case.
- Not done: authn/authz, encryption at rest, CSRF considerations once cookies exist, PII retention rules.

## Productionising

1. Replace SQLite with PostgreSQL and run migrations. Keep the append-only trigger and anchor the chain head periodically (object lock storage or a signed ledger).
2. Move the supervisor onto a durable queue or workflow engine so runs resume after crashes and agents scale independently. Keep each agent behind its schema as a service.
3. Add SSO, role-based access (analyst, approver, auditor), and a four-eyes rule for overrides.
4. Integrate real services behind the same interfaces: document OCR, registry lookups, sanctions and adverse media screening.
5. Observability: structured logs with run ids, metrics per agent (latency, failure, retry), alerts on degraded runs, trace export.
6. CI with tests, dependency audit, container image, secrets manager, retention and deletion policy for personal data.

## Increasing autonomy safely

The autonomy decision is isolated in one pure function, which makes it the right place to evolve:

1. Run in shadow mode: agents decide, humans decide independently, compare and measure agreement per case type.
2. Keep mode 1 for everything until agreement and error rates are known. Review the overrides to find systematic gaps.
3. Enable automatic approval only for narrow, low-risk segments with a high confidence bar. Never automatic for reject, PEP, sanctions or degraded runs.
4. Sample a fixed percentage of automatic approvals for human QA, and add a kill switch that returns everything to mode 1.
5. Calibrate the confidence value against real outcomes before trusting the threshold, version the policy, and log which policy version decided each case.
6. Widen the segments gradually and only when monitoring stays within agreed error budgets.

## Configuration

See `.env.example`. The server reads `.env` from the repository root and resolves a relative `DB_PATH` from there, whichever directory it is started in. Every variable is validated at start-up, and an invalid value (for example `AS_OF_DATE=2026-13-01` or `AGENT_MAX_ATTEMPTS=abc`) stops the server with a message naming it; an empty value means "use the default". Key variables: `PORT`, `CORS_ORIGIN`, `DB_PATH`, `AS_OF_DATE`, `AGENT_MAX_ATTEMPTS`, `AGENT_TIMEOUT_MS`, `RUN_BUDGET_MS`, `ALLOW_FAULT_INJECTION`, `EXPLAINER`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`.

---

If this project is useful to you, please give this repo a star. It helps other people find it.
