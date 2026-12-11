import crypto from 'node:crypto';
import type {
  AgentId,
  AuditEventType,
  AutonomyMode,
  Decision,
  Fault,
  HumanDecisionInput,
  OnboardingCase,
  RecommendationOutput,
  RunState,
  RunView,
  StepRecord,
} from '@reviewer/shared';
import type { Agents } from '../agents/registry.js';
import type { AnyAgent } from '../agents/types.js';
import type { RecommendationInput } from '../agents/recommendation.js';
import { verifyChain, type Store } from '../db/store.js';
import { ACTION_FOR, ActionExecutor } from './executor.js';
import { evaluatePolicy } from './policy.js';

export interface SupervisorConfig {
  /** Total attempts per agent (first try plus retries). */
  maxAttempts: number;
  attemptTimeoutMs: number;
  backoffMs: number;
  /** Hard wall-clock budget for the whole automated part of a run. */
  runBudgetMs: number;
  asOf: () => string;
  now: () => Date;
  allowFaults: boolean;
}

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export class BadInputError extends Error {}

type SpecialistId = 'completeness' | 'identity' | 'risk';
const SPECIALISTS: SpecialistId[] = ['completeness', 'identity', 'risk'];
const sha = (x: unknown) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Supervisor / orchestrator. Owns the workflow state machine:
 *
 *   RUNNING --(specialists in parallel)--> recommendation --> policy gate
 *     gate = auto  --> action executed by policy authorization --> COMPLETED
 *     gate = human --> AWAITING_APPROVAL (mode 1) or ESCALATED (mode 2) --human decision--> COMPLETED
 *
 * Termination conditions (a run always ends in one of these, or waits for a human):
 *   - COMPLETED: an action was executed with authorization (policy or human)
 *   - AWAITING_APPROVAL / ESCALATED: automated work is finished, only a human can move it on
 *   - FAILED: unexpected internal error (never a business outcome)
 * Bounds: max attempts per agent, per-attempt timeout, total run budget. Hitting a bound degrades the
 * result to a referral; it never produces an approval.
 */
export class Supervisor {
  private readonly executor = new ActionExecutor();

  constructor(private readonly deps: { agents: Agents; store: Store; cfg: SupervisorConfig }) {}

  async start(c: OnboardingCase, mode: AutonomyMode, fault?: Fault): Promise<RunView> {
    const { store, cfg } = this.deps;
    const activeFault = cfg.allowFaults ? fault : undefined;
    const now = cfg.now().toISOString();
    const run: RunState = {
      id: `run_${crypto.randomUUID()}`,
      caseId: c.id,
      mode,
      status: 'RUNNING',
      steps: (['completeness', 'identity', 'risk', 'recommendation'] as AgentId[]).map((agent) => ({ agent, status: 'pending', attempts: 0 })),
      fault: activeFault,
      createdAt: now,
      updatedAt: now,
    };
    store.saveRun(run);
    const log = (type: AuditEventType, actor: string, data: Record<string, unknown> = {}) => store.appendEvent(run.id, type, actor, data, cfg.now().toISOString());
    const deadline = Date.now() + cfg.runBudgetMs;

    log('RUN_STARTED', 'supervisor', { caseId: c.id, mode, asOf: cfg.asOf(), injectedFault: activeFault ?? null });
    log('PLAN_CREATED', 'supervisor', {
      stages: [['completeness', 'identity', 'risk'], ['recommendation'], ['policy_gate']],
      limits: { maxAttempts: cfg.maxAttempts, attemptTimeoutMs: cfg.attemptTimeoutMs, runBudgetMs: cfg.runBudgetMs },
      termination: ['COMPLETED after an authorized action', 'AWAITING_APPROVAL or ESCALATED when a human must decide', 'degraded referral when an agent fails or the budget is exhausted'],
    });

    try {
      // Stage 1: independent specialists run in parallel, each with its own typed input slice.
      const inputs = {
        completeness: { applicantType: c.applicantType, employmentStatus: c.employment.status, identityExpiry: c.identity.expiryDate, proofOfAddressIssued: c.address.proof?.issuedDate, documents: c.documents },
        identity: {
          customer: { fullName: c.customer.fullName, dateOfBirth: c.customer.dateOfBirth },
          identity: { nameOnDocument: c.identity.nameOnDocument, dateOfBirthOnDocument: c.identity.dateOfBirthOnDocument },
          declaredAddress: `${c.address.declared.line1}, ${c.address.declared.city} ${c.address.declared.postcode}, ${c.address.declared.country}`,
          addressOnProof: c.address.proof?.addressOnDocument,
          company: c.company ? { legalName: c.company.legalName, registryName: c.company.registryName, directors: c.company.directors, registryDirectors: c.company.registryDirectors } : undefined,
        },
        risk: {
          pepDeclared: c.customer.pepDeclared,
          employmentStatus: c.employment.status,
          annualIncome: c.employment.annualIncome,
          sourceOfFunds: c.employment.sourceOfFunds,
          indicators: { sanctionsScreening: c.riskIndicators.sanctionsScreening, adverseMedia: c.riskIndicators.adverseMedia, highRiskCountryExposure: c.riskIndicators.highRiskCountryExposure, expectedMonthlyVolume: c.riskIndicators.expectedMonthlyVolume, channel: c.riskIndicators.channel },
        },
      };
      await Promise.all(SPECIALISTS.map((id) => this.runStep(run, id, inputs[id], activeFault, deadline, log)));

      // Stage 2: recommendation, built only from validated outputs.
      const out = (id: SpecialistId) => run.steps.find((s) => s.agent === id)!.output ?? null;
      const failedAgents = SPECIALISTS.filter((id) => run.steps.find((s) => s.agent === id)!.status !== 'succeeded');
      const recInput = { completeness: out('completeness'), identity: out('identity'), risk: out('risk'), failedAgents } as RecommendationInput;
      await this.runStep(run, 'recommendation', recInput, activeFault, deadline, log);

      const recStep = run.steps.find((s) => s.agent === 'recommendation')!;
      if (recStep.status === 'succeeded') {
        run.recommendation = recStep.output as RecommendationOutput;
      } else {
        // The recommendation agent itself failed: the supervisor produces a fail-safe referral.
        run.recommendation = this.failSafe(failedAgents.length ? failedAgents : ['recommendation']);
        log('DEGRADED_FALLBACK', 'supervisor', { reason: 'recommendation agent unavailable', decision: 'refer' });
      }
      log('RECOMMENDATION_PRODUCED', 'recommendation', { decision: run.recommendation.decision, confidence: run.recommendation.confidence, degraded: run.recommendation.degraded, basedOn: run.recommendation.basedOn, outputHash: sha(run.recommendation) });

      // Stage 3: policy gate decides who may act. Agents never reach the executor.
      run.disposition = evaluatePolicy(mode, run.recommendation, run.steps);
      log('POLICY_EVALUATED', 'policy_gate', { mode, route: run.disposition.route, rationale: run.disposition.rationale });

      if (run.disposition.route === 'auto') {
        this.executeAction(run, run.recommendation.decision, { kind: 'auto_policy', ref: 'policy:exception_only:v1' }, 'Executed automatically under policy.', log);
        run.status = 'COMPLETED';
        log('RUN_COMPLETED', 'supervisor', { status: run.status, executedBy: 'auto_policy' });
      } else {
        run.status = mode === 'human_approval_required' ? 'AWAITING_APPROVAL' : 'ESCALATED';
        log('AWAITING_HUMAN', 'supervisor', { status: run.status, why: run.disposition.rationale });
      }
    } catch (err) {
      run.status = 'FAILED';
      log('RUN_COMPLETED', 'supervisor', { status: 'FAILED', error: err instanceof Error ? err.message : String(err) });
      console.error(JSON.stringify({ event: 'run_failed', runId: run.id, message: err instanceof Error ? err.message : String(err) }));
    }
    run.updatedAt = cfg.now().toISOString();
    store.saveRun(run);
    return this.view(run.id);
  }

  async decide(runId: string, input: HumanDecisionInput): Promise<RunView> {
    const { store, cfg } = this.deps;
    const run = store.getRun(runId);
    if (!run) throw new NotFoundError('Run not found.');
    if (run.status !== 'AWAITING_APPROVAL' && run.status !== 'ESCALATED') throw new ConflictError(`Run is ${run.status}; a decision can only be recorded while it awaits a human.`);
    const rec = run.recommendation;
    if (!rec) throw new ConflictError('Run has no recommendation to decide on.');

    let final: Decision = rec.decision;
    if (input.choice === 'override') {
      if (!input.overrideTo) throw new BadInputError('overrideTo is required when overriding.');
      if (input.note.length < 5) throw new BadInputError('A note of at least 5 characters is required when overriding the recommendation.');
      final = input.overrideTo;
    }
    if (final === 'approve' && hasHardStop(run)) throw new ConflictError('A confirmed sanctions match is a hard stop. The application cannot be approved, even by override.');
    const log = (type: AuditEventType, actor: string, data: Record<string, unknown> = {}) => store.appendEvent(run.id, type, actor, data, cfg.now().toISOString());
    run.humanDecision = { choice: input.choice, finalDecision: final, recommended: rec.decision, reviewer: input.reviewer, note: input.note, at: cfg.now().toISOString() };
    log('HUMAN_DECISION', `human:${input.reviewer}`, { choice: input.choice, recommended: rec.decision, final, note: input.note });
    this.executeAction(run, final, { kind: 'human', ref: input.reviewer }, input.note || `Approved by ${input.reviewer}.`, log);
    run.status = 'COMPLETED';
    log('RUN_COMPLETED', 'supervisor', { status: run.status, executedBy: `human:${input.reviewer}` });
    run.updatedAt = cfg.now().toISOString();
    store.saveRun(run);
    return this.view(run.id);
  }

  view(runId: string): RunView {
    const run = this.deps.store.getRun(runId);
    if (!run) throw new NotFoundError('Run not found.');
    const events = this.deps.store.events(runId);
    return { run, events, chainValid: verifyChain(events) };
  }

  private executeAction(run: RunState, decision: Decision, authorization: { kind: 'auto_policy' | 'human'; ref: string }, note: string, log: (t: AuditEventType, a: string, d?: Record<string, unknown>) => unknown) {
    run.action = this.executor.execute({ type: ACTION_FOR[decision], caseId: run.caseId, authorization, hardStop: hasHardStop(run), note }, this.deps.cfg.now());
    log('ACTION_EXECUTED', 'executor', { type: run.action.type, authorization, decision });
  }

  private failSafe(failed: string[]): RecommendationOutput {
    return {
      agent: 'recommendation',
      decision: 'refer',
      confidence: 0.3,
      reasons: [{ agent: 'recommendation', code: 'AUTOMATION_UNAVAILABLE', message: `Automated review could not be completed (${failed.join(', ')}). Manual review required.` }],
      conditions: ['Complete the review manually.'],
      basedOn: [],
      degraded: true,
      explanation: 'Automated analysis failed, so the case is referred for manual review. No approval is possible in this state.',
    };
  }

  /** One workflow step with validation, timeout, bounded retry and full audit. */
  private async runStep(run: RunState, id: AgentId, input: unknown, fault: Fault | undefined, deadline: number, log: (t: AuditEventType, a: string, d?: Record<string, unknown>) => unknown): Promise<void> {
    const { cfg, store } = this.deps;
    const agent = (this.deps.agents as unknown as Record<AgentId, AnyAgent>)[id];
    const step = run.steps.find((s) => s.agent === id) as StepRecord;
    step.status = 'running';
    step.startedAt = cfg.now().toISOString();
    log('AGENT_STARTED', id, { inputHash: sha(input) });

    const parsedInput = agent.inputSchema.safeParse(input);
    if (!parsedInput.success) {
      step.status = 'failed';
      step.error = { kind: 'invalid_output', message: `Input contract violated: ${parsedInput.error?.issues[0]?.message}` };
      step.finishedAt = cfg.now().toISOString();
      log('AGENT_FAILED', id, { error: step.error });
      store.saveRun(run);
      return;
    }

    for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
      step.attempts = attempt;
      const remaining = deadline - Date.now();
      try {
        if (remaining <= 0) throw Object.assign(new Error('Run time budget exhausted.'), { kind: 'timeout' as const });
        const raw = await this.withTimeout(this.invoke(id, agent, parsedInput.data, fault, attempt), Math.min(cfg.attemptTimeoutMs, remaining));
        const checked = agent.outputSchema.safeParse(raw);
        if (!checked.success) throw Object.assign(new Error(`Output contract violated: ${checked.error?.issues[0]?.message}`), { kind: 'invalid_output' as const });
        step.status = 'succeeded';
        step.output = checked.data as StepRecord['output'];
        step.error = undefined;
        step.finishedAt = cfg.now().toISOString();
        log('AGENT_COMPLETED', id, { attempts: attempt, outputHash: sha(checked.data), summary: summarise(checked.data) });
        store.saveRun(run);
        return;
      } catch (err) {
        const kind = (err as { kind?: 'timeout' | 'invalid_output' }).kind ?? 'error';
        step.error = { kind, message: err instanceof Error ? err.message : String(err) };
        log('AGENT_ATTEMPT_FAILED', id, { attempt, of: cfg.maxAttempts, error: step.error });
        if (kind === 'timeout' && deadline - Date.now() <= 0) break;
        if (attempt < cfg.maxAttempts) await sleep(cfg.backoffMs * 2 ** (attempt - 1));
      }
    }
    step.status = 'failed';
    step.finishedAt = cfg.now().toISOString();
    log('AGENT_FAILED', id, { attempts: step.attempts, error: step.error ?? null });
    store.saveRun(run);
  }

  private async invoke(id: AgentId, agent: AnyAgent, input: unknown, fault: Fault | undefined, attempt: number): Promise<unknown> {
    if (fault && fault.agent === id) {
      if (fault.type === 'throw') throw new Error('Injected fault: agent crashed.');
      if (fault.type === 'flaky' && attempt === 1) throw new Error('Injected fault: transient error.');
      if (fault.type === 'timeout') return new Promise(() => undefined);
      if (fault.type === 'invalid_output') return { agent: id, unexpected: true };
    }
    return agent.run(input, { asOf: this.deps.cfg.asOf() });
  }

  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`Timed out after ${ms} ms.`), { kind: 'timeout' as const })), ms);
    });
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
  }
}

/** True when the risk agent's validated output raised a hard stop. */
function hasHardStop(run: RunState): boolean {
  const risk = run.steps.find((s) => s.agent === 'risk')?.output;
  return risk?.agent === 'risk' && risk.hardStop;
}

function summarise(o: unknown): Record<string, unknown> {
  const x = o as Record<string, unknown>;
  switch (x.agent) {
    case 'completeness':
      return { status: x.status, missing: x.missing, expired: x.expired, stale: x.stale, invalid: x.invalid };
    case 'identity':
      return { overall: x.overall };
    case 'risk':
      return { score: x.score, level: x.level, hardStop: x.hardStop };
    default:
      return { decision: x.decision, confidence: x.confidence };
  }
}
