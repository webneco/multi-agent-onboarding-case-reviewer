import { describe, expect, it } from 'vitest';
import type { RecommendationOutput, StepRecord } from '@reviewer/shared';
import { verifyChain } from '../src/db/store.js';
import { ActionExecutor, ExecutionBlockedError } from '../src/orchestrator/executor.js';
import { evaluatePolicy } from '../src/orchestrator/policy.js';
import { BadInputError, ConflictError } from '../src/orchestrator/supervisor.js';
import type { OnboardingCase } from '@reviewer/shared';
import { caseById, setup } from './helpers.js';

const types = (v: { events: { type: string }[] }) => v.events.map((e) => e.type);

describe('mode 1: human approval required', () => {
  it('runs the workflow, recommends, and waits for a human even for a clean case', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required');
    expect(v.run.status).toBe('AWAITING_APPROVAL');
    expect(v.run.recommendation?.decision).toBe('approve');
    expect(v.run.action).toBeUndefined(); // recommendation is not an action
    expect(types(v)).not.toContain('ACTION_EXECUTED');
    expect(v.chainValid).toBe(true);
  });

  it('executes only after a human decision, authorised by that human', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required');
    const done = await supervisor.decide(v.run.id, { choice: 'accept', reviewer: 'Asha Menon', note: '' });
    expect(done.run.status).toBe('COMPLETED');
    expect(done.run.action).toMatchObject({ type: 'OPEN_ACCOUNT', authorization: { kind: 'human', ref: 'Asha Menon' } });
    expect(done.chainValid).toBe(true);
  });

  it('override requires a note and a target, and is recorded with both decisions', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required');
    await expect(supervisor.decide(v.run.id, { choice: 'override', reviewer: 'Asha Menon', note: '' })).rejects.toBeInstanceOf(BadInputError);
    await expect(supervisor.decide(v.run.id, { choice: 'override', overrideTo: 'refer', reviewer: 'Asha Menon', note: 'no' })).rejects.toBeInstanceOf(BadInputError);
    const done = await supervisor.decide(v.run.id, { choice: 'override', overrideTo: 'refer', reviewer: 'Asha Menon', note: 'Customer asked to wait for salary slip' });
    expect(done.run.humanDecision).toMatchObject({ recommended: 'approve', finalDecision: 'refer' });
    expect(done.run.action?.type).toBe('REQUEST_MORE_INFORMATION');
  });

  it('a run can be decided only once', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required');
    await supervisor.decide(v.run.id, { choice: 'accept', reviewer: 'Asha Menon', note: '' });
    await expect(supervisor.decide(v.run.id, { choice: 'accept', reviewer: 'Asha Menon', note: '' })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('mode 2: human review only on exception', () => {
  it('auto-approves a clean case, authorised by policy, with a full trace', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'exception_only');
    expect(v.run.status).toBe('COMPLETED');
    expect(v.run.disposition?.route).toBe('auto');
    expect(v.run.action).toMatchObject({ type: 'OPEN_ACCOUNT', authorization: { kind: 'auto_policy' } });
    expect(types(v)).toEqual(expect.arrayContaining(['RUN_STARTED', 'PLAN_CREATED', 'AGENT_STARTED', 'AGENT_COMPLETED', 'RECOMMENDATION_PRODUCED', 'POLICY_EVALUATED', 'ACTION_EXECUTED', 'RUN_COMPLETED']));
  });

  it.each([
    ['CASE-002', 'refer'],
    ['CASE-003', 'refer'],
    ['CASE-004', 'refer'],
    ['CASE-005', 'reject'],
  ])('escalates %s (%s) to a human and executes nothing', async (id, decision) => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById(id), 'exception_only');
    expect(v.run.recommendation?.decision).toBe(decision);
    expect(v.run.status).toBe('ESCALATED');
    expect(v.run.action).toBeUndefined();
  });

  it.each([
    ['a potential sanctions match', (c: OnboardingCase) => { c.riskIndicators.sanctionsScreening = 'potential_match'; }],
    ['a declared PEP', (c: OnboardingCase) => { c.customer.pepDeclared = true; }],
    ['high-risk country exposure', (c: OnboardingCase) => { c.riskIndicators.highRiskCountryExposure = true; }],
  ])('%s on its own is referred for enhanced due diligence, never recommended for approval', async (_label, mutate) => {
    const { supervisor } = setup();
    const c = caseById('CASE-001');
    mutate(c);
    const v = await supervisor.start(c, 'human_approval_required');
    expect(v.run.recommendation?.decision).toBe('refer');
    expect(v.run.recommendation?.conditions).toContain('Enhanced due diligence required before any decision.');
  });

  it('an approval with conditions (company with registry name variance) is escalated, not automatic', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-006'), 'exception_only');
    expect(v.run.recommendation).toMatchObject({ decision: 'approve' });
    expect(v.run.recommendation!.conditions.length).toBeGreaterThan(0);
    expect(v.run.status).toBe('ESCALATED');
  });

  it('a confirmed sanctions match is rejected only after a human confirms', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-005'), 'exception_only');
    const done = await supervisor.decide(v.run.id, { choice: 'accept', reviewer: 'Compliance Lead', note: 'Match confirmed' });
    expect(done.run.action).toMatchObject({ type: 'DECLINE_APPLICATION', authorization: { kind: 'human' } });
  });

  it('a confirmed sanctions match cannot be overridden to approve, and the run stays open for a valid decision', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-005'), 'human_approval_required');
    await expect(supervisor.decide(v.run.id, { choice: 'override', overrideTo: 'approve', reviewer: 'xx', note: 'looks fine' })).rejects.toBeInstanceOf(ConflictError);
    const after = supervisor.view(v.run.id);
    expect(after.run.status).toBe('AWAITING_APPROVAL');
    expect(after.run.action).toBeUndefined();
    expect(types(after)).not.toContain('ACTION_EXECUTED');
    const done = await supervisor.decide(v.run.id, { choice: 'override', overrideTo: 'refer', reviewer: 'Compliance Lead', note: 'Escalating to the MLRO first' });
    expect(done.run.action?.type).toBe('REQUEST_MORE_INFORMATION');
  });
});

describe('failure and retry handling', () => {
  it('retries a flaky agent and succeeds, recording the failed attempt', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required', { agent: 'risk', type: 'flaky' });
    const step = v.run.steps.find((s) => s.agent === 'risk')!;
    expect(step).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(types(v)).toContain('AGENT_ATTEMPT_FAILED');
    expect(v.run.recommendation?.degraded).toBe(false);
  });

  it.each(['throw', 'invalid_output', 'timeout'] as const)('a permanently failing agent (%s) degrades to a referral and never to an approval', async (type) => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'identity', type });
    const step = v.run.steps.find((s) => s.agent === 'identity')!;
    expect(step.status).toBe('failed');
    expect(step.attempts).toBe(3);
    expect(v.run.recommendation).toMatchObject({ decision: 'refer', degraded: true });
    expect(v.run.status).toBe('ESCALATED'); // even in exception mode a clean-looking case is not auto-approved
    expect(v.run.action).toBeUndefined();
    expect(types(v)).toContain('AGENT_FAILED');
  });

  it('classifies the failure kind', async () => {
    const { supervisor } = setup();
    expect((await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'risk', type: 'timeout' })).run.steps.find((s) => s.agent === 'risk')!.error?.kind).toBe('timeout');
    expect((await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'risk', type: 'invalid_output' })).run.steps.find((s) => s.agent === 'risk')!.error?.kind).toBe('invalid_output');
  });

  it('if the recommendation agent itself fails, the supervisor produces a fail-safe referral', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'recommendation', type: 'throw' });
    expect(v.run.recommendation).toMatchObject({ decision: 'refer', degraded: true });
    expect(types(v)).toContain('DEGRADED_FALLBACK');
    expect(v.run.status).toBe('ESCALATED');
  });

  it('an exhausted run budget terminates the workflow with a referral', async () => {
    const { supervisor } = setup({ runBudgetMs: 20, attemptTimeoutMs: 1000 });
    const v = await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'risk', type: 'timeout' });
    expect(v.run.steps.find((s) => s.agent === 'risk')!.status).toBe('failed');
    expect(v.run.recommendation?.decision).toBe('refer');
  });

  it('fault injection is ignored when disabled', async () => {
    const { supervisor } = setup({ allowFaults: false });
    const v = await supervisor.start(caseById('CASE-001'), 'exception_only', { agent: 'risk', type: 'throw' });
    expect(v.run.status).toBe('COMPLETED');
  });
});

describe('separation between recommendation and execution', () => {
  it('the executor refuses actions without authorization', () => {
    expect(() => new ActionExecutor().execute({ type: 'OPEN_ACCOUNT', caseId: 'x', hardStop: false, note: '' }, new Date())).toThrow(ExecutionBlockedError);
  });
  it('the executor refuses automatic declines and referrals even if the gate were bypassed', () => {
    const ex = new ActionExecutor();
    for (const type of ['DECLINE_APPLICATION', 'REQUEST_MORE_INFORMATION'] as const) {
      expect(() => ex.execute({ type, caseId: 'x', hardStop: false, note: '', authorization: { kind: 'auto_policy', ref: 'p' } }, new Date())).toThrow(ExecutionBlockedError);
    }
  });
  it('the executor never opens an account on a hard stop, even with human authorization', () => {
    const ex = new ActionExecutor();
    expect(() => ex.execute({ type: 'OPEN_ACCOUNT', caseId: 'x', hardStop: true, note: '', authorization: { kind: 'human', ref: 'Compliance Lead' } }, new Date())).toThrow(ExecutionBlockedError);
    expect(ex.execute({ type: 'DECLINE_APPLICATION', caseId: 'x', hardStop: true, note: '', authorization: { kind: 'human', ref: 'Compliance Lead' } }, new Date()).type).toBe('DECLINE_APPLICATION');
  });
  const base: RecommendationOutput = { agent: 'recommendation', decision: 'approve', confidence: 0.95, reasons: [], conditions: [], basedOn: [], degraded: false, explanation: 'x' };
  const cleanSteps = (): StepRecord[] => [
    { agent: 'completeness', status: 'succeeded', attempts: 1, output: { agent: 'completeness', status: 'complete', required: ['identity'], missing: [], expired: [], stale: [], invalid: [], findings: [], confidence: 0.95 } },
    { agent: 'identity', status: 'succeeded', attempts: 1, output: { agent: 'identity', overall: 'consistent', checks: [{ field: 'Full name', status: 'match', declared: 'A B', observed: 'A B', similarity: 1 }], findings: [], confidence: 0.92 } },
    { agent: 'risk', status: 'succeeded', attempts: 1, output: { agent: 'risk', score: 0, level: 'low', hardStop: false, factors: [], findings: [], confidence: 0.9 } },
  ];
  it('policy: reject, refer, low confidence or degraded results are never automatic', () => {
    const ok = cleanSteps();
    expect(evaluatePolicy('exception_only', base, ok).route).toBe('auto');
    expect(evaluatePolicy('exception_only', { ...base, decision: 'reject' }, ok).route).toBe('human');
    expect(evaluatePolicy('exception_only', { ...base, confidence: 0.8 }, ok).route).toBe('human');
    expect(evaluatePolicy('exception_only', { ...base, degraded: true }, ok).route).toBe('human');
    expect(evaluatePolicy('human_approval_required', base, ok).route).toBe('human');
  });
  it('policy: a confident approval is still not automatic unless the specialist evidence is clean', () => {
    const withOutput = (agent: StepRecord['agent'], patch: Record<string, unknown>) =>
      cleanSteps().map((s) => (s.agent === agent ? ({ ...s, output: { ...s.output!, ...patch } } as StepRecord) : s));
    const cases: [string, StepRecord[]][] = [
      ['unchecked address', withOutput('identity', { checks: [{ field: 'Address', status: 'not_checked', declared: 'x', observed: 'none', similarity: 0 }] })],
      ['identity variance', withOutput('identity', { checks: [{ field: 'Full name', status: 'variance', declared: 'x', observed: 'y', similarity: 0.9 }] })],
      ['low specialist confidence', withOutput('identity', { confidence: 0.7 })],
      ['a low-level risk factor', withOutput('risk', { score: 10, factors: [{ code: 'SOURCE_OF_FUNDS_UNCLEAR', description: 'x', points: 10 }] })],
      ['incomplete pack', withOutput('completeness', { status: 'incomplete' })],
      ['missing specialist output', cleanSteps().filter((s) => s.agent !== 'risk')],
    ];
    for (const [label, steps] of cases) expect(evaluatePolicy('exception_only', base, steps).route, label).toBe('human');
    const rationale = evaluatePolicy('exception_only', base, cases[1]![1]).rationale.join(' ');
    expect(rationale).not.toMatch(/"x"|"y"/); // rationale goes to the audit trail: codes and counts only
  });
  it.each([
    ['no address proof data, so the address was never verified', (c: OnboardingCase) => void delete c.address.proof],
    ['no source of funds, onboarded through an agent', (c: OnboardingCase) => { c.employment.sourceOfFunds = ''; c.riskIndicators.channel = 'agent'; }],
    ['student with 1.2M monthly volume and no income', (c: OnboardingCase) => { c.employment = { status: 'student', sourceOfFunds: 'Family' }; c.riskIndicators.expectedMonthlyVolume = 1_200_000; c.documents = c.documents.filter((d) => d.type !== 'income_proof'); }],
  ])('exception mode does not auto-approve when %s', async (_label, mutate) => {
    const { supervisor } = setup();
    const c = caseById('CASE-001');
    mutate(c);
    const v = await supervisor.start(c, 'exception_only');
    expect(v.run.status).toBe('ESCALATED');
    expect(v.run.action).toBeUndefined();
  });
  it('agent outputs contain no executable action', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-001'), 'human_approval_required');
    const json = JSON.stringify(v.run.steps.map((s) => s.output));
    expect(json).not.toMatch(/OPEN_ACCOUNT|DECLINE_APPLICATION|authorization/);
  });
});

describe('audit trail', () => {
  it('is a valid hash chain and detects tampering, deletion and reordering', async () => {
    const { supervisor, store } = setup();
    const v = await supervisor.start(caseById('CASE-002'), 'human_approval_required');
    expect(verifyChain(v.events)).toBe(true);
    const edited = structuredClone(v.events);
    edited[3]!.data = { ...edited[3]!.data, tampered: true };
    expect(verifyChain(edited)).toBe(false);
    expect(verifyChain(v.events.filter((_, i) => i !== 2))).toBe(false);
    expect(verifyChain([v.events[1]!, v.events[0]!, ...v.events.slice(2)])).toBe(false);
    // The database itself refuses updates and deletes.
    expect(() => store.db.prepare('UPDATE events SET type = ? WHERE seq = 1').run('X')).toThrow(/append-only/);
    expect(() => store.db.prepare('DELETE FROM events').run()).toThrow(/append-only/);
  });

  it('explains the outcome: reasons cite the agent that raised them', async () => {
    const { supervisor } = setup();
    const v = await supervisor.start(caseById('CASE-002'), 'human_approval_required');
    expect(v.run.recommendation!.reasons.map((r) => r.agent)).toContain('identity');
    expect(v.run.recommendation!.explanation).toMatch(/referring the case/);
  });
});
