import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { caseById, setup } from './helpers.js';

let app: ReturnType<typeof createApp>;
beforeEach(() => {
  const s = setup({ attemptTimeoutMs: 50 });
  app = createApp({ store: s.store, supervisor: s.supervisor, agents: s.agents });
});

describe('API', () => {
  it('lists agents with explicit responsibilities and the sample cases', async () => {
    const agents = await request(app).get('/api/agents');
    expect(agents.body.data.agents.map((a: { id: string }) => a.id)).toEqual(['completeness', 'identity', 'risk', 'recommendation']);
    expect(agents.body.data.agents.every((a: { goal: string; input: string; output: string }) => a.goal && a.input && a.output)).toBe(true);
    expect((await request(app).get('/api/cases')).body.data).toHaveLength(6);
  });

  it('runs a case end to end: start, escalate, human decision, audit chain valid', async () => {
    const start = await request(app).post('/api/runs').send({ caseId: 'CASE-002', mode: 'exception_only' });
    expect(start.status).toBe(201);
    expect(start.body.data.run.status).toBe('ESCALATED');
    const id = start.body.data.run.id;
    const done = await request(app).post(`/api/runs/${id}/decision`).send({ choice: 'accept', reviewer: 'Asha Menon' });
    expect(done.status).toBe(200);
    expect(done.body.data.run.status).toBe('COMPLETED');
    expect(done.body.data.chainValid).toBe(true);
    expect((await request(app).post(`/api/runs/${id}/decision`).send({ choice: 'accept', reviewer: 'Asha Menon' })).status).toBe(409);
    expect((await request(app).get(`/api/runs/${id}`)).body.data.events.length).toBeGreaterThan(8);
  });

  it('validates requests', async () => {
    expect((await request(app).post('/api/runs').send({ caseId: 'CASE-001', mode: 'yolo' })).status).toBe(400);
    expect((await request(app).post('/api/runs').send({ caseId: 'NOPE-001', mode: 'exception_only' })).status).toBe(404);
    expect((await request(app).get('/api/runs/not-a-run')).status).toBe(404);
    const v = await request(app).post('/api/runs').send({ caseId: 'CASE-001', mode: 'human_approval_required' });
    expect((await request(app).post(`/api/runs/${v.body.data.run.id}/decision`).send({ choice: 'override', reviewer: 'A' })).status).toBe(400);
    expect((await request(app).post(`/api/runs/${v.body.data.run.id}/decision`).send({ choice: 'override', reviewer: 'Asha', note: 'short' })).status).toBe(400);
  });

  it('accepts a valid uploaded case and rejects invalid or conflicting ones with field level issues', async () => {
    const c = { ...caseById('CASE-001'), id: 'UPLOAD-1', title: 'Uploaded clean case' };
    expect((await request(app).post('/api/cases').send(c)).status).toBe(201);
    const run = await request(app).post('/api/runs').send({ caseId: 'UPLOAD-1', mode: 'exception_only' });
    expect(run.body.data.run.status).toBe('COMPLETED');

    const bad = await request(app).post('/api/cases').send({ ...c, id: 'UPLOAD-2', customer: { ...c.customer, dateOfBirth: '18/04/1992' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.issues[0].path).toBe('customer.dateOfBirth');
    expect((await request(app).post('/api/cases').send({ ...c, id: 'CASE-001' })).status).toBe(409);
    expect((await request(app).post('/api/cases').set('content-type', 'application/json').send('{oops')).status).toBe(400);
  });

  it('rejects impossible calendar dates and a company applicant without company details', async () => {
    const c = caseById('CASE-001');
    for (const expiryDate of ['9999-99-99', '2027-02-31']) {
      const res = await request(app).post('/api/cases').send({ ...c, id: 'BAD-DATE', identity: { ...c.identity, expiryDate } });
      expect(res.status).toBe(400);
      expect(res.body.error.issues.map((i: { path: string }) => i.path)).toContain('identity.expiryDate');
    }
    const company = caseById('CASE-006');
    delete company.company;
    const res = await request(app).post('/api/cases').send({ ...company, id: 'NO-REGISTRY' });
    expect(res.status).toBe(400);
    expect(res.body.error.issues.map((i: { path: string }) => i.path)).toContain('company');
  });

  it('injected agent failure is visible in the run view', async () => {
    const res = await request(app).post('/api/runs').send({ caseId: 'CASE-001', mode: 'exception_only', fault: { agent: 'identity', type: 'throw' } });
    expect(res.body.data.run.recommendation.degraded).toBe(true);
    expect(res.body.data.run.steps.find((s: { agent: string }) => s.agent === 'identity').status).toBe('failed');
  });
});
