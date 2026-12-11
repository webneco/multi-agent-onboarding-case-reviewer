import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, HumanDecisionSchema, OnboardingCaseSchema, StartRunSchema, type AgentDescriptor, type ApiError, type ApiResponse } from '@reviewer/shared';
import type { Agents } from './agents/registry.js';
import { config } from './config.js';
import type { Store } from './db/store.js';
import { BadInputError, ConflictError, NotFoundError, type Supervisor } from './orchestrator/supervisor.js';

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string;
  }
}

export interface AppDeps {
  store: Store;
  supervisor: Supervisor;
  agents: Agents;
  rateLimitPerMinute?: number;
}

const ok = <T,>(req: Request, data: T): ApiResponse<T> => ({ ok: true, data, requestId: req.requestId });
const fail = (req: Request, error: ApiError): ApiResponse<never> => ({ ok: false, error, requestId: req.requestId });
const RUN_ID = /^run_[0-9a-f-]{36}$/;
const CASE_ID = /^[A-Za-z0-9_-]{3,40}$/;

export function createApp({ store, supervisor, agents, rateLimitPerMinute = config.rateLimitPerMinute }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '100kb' }));
  app.use((req, _res, next) => {
    req.requestId = crypto.randomUUID();
    next();
  });
  app.use('/api', rateLimit({ windowMs: 60_000, limit: rateLimitPerMinute, standardHeaders: true, legacyHeaders: false, handler: (req, res) => void res.status(429).json(fail(req, { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' })) }));

  const issues = (e: import('zod').ZodError) => e.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message }));
  const invalid = (req: Request, res: Response, e: import('zod').ZodError) => void res.status(400).json(fail(req, { code: 'INVALID_REQUEST', message: 'The request is not valid.', issues: issues(e) }));

  app.get('/api/health', (req, res) => void res.json(ok(req, { status: 'up' })));

  app.get('/api/agents', (req, res) => {
    const list: AgentDescriptor[] = AGENT_IDS.map((id) => agents[id].describe());
    res.json(ok(req, { agents: list, config: { faultInjection: config.allowFaults, maxAttempts: config.maxAttempts } }));
  });

  app.get('/api/cases', (req, res) => void res.json(ok(req, store.listCases())));
  app.get('/api/cases/:id', (req, res) => {
    const c = CASE_ID.test(req.params.id!) ? store.getCase(req.params.id!) : undefined;
    if (!c) return void res.status(404).json(fail(req, { code: 'NOT_FOUND', message: 'Case not found.' }));
    res.json(ok(req, c));
  });
  app.post('/api/cases', (req, res) => {
    const parsed = OnboardingCaseSchema.safeParse(req.body);
    if (!parsed.success) return invalid(req, res, parsed.error);
    if (store.caseSource(parsed.data.id) === 'sample') return void res.status(409).json(fail(req, { code: 'CONFLICT', message: 'That id belongs to a built-in sample case. Use a different id.' }));
    store.upsertCase(parsed.data, 'uploaded', new Date().toISOString());
    res.status(201).json(ok(req, { id: parsed.data.id }));
  });

  app.post('/api/runs', async (req, res, next) => {
    try {
      const parsed = StartRunSchema.safeParse(req.body);
      if (!parsed.success) return invalid(req, res, parsed.error);
      const c = store.getCase(parsed.data.caseId);
      if (!c) return void res.status(404).json(fail(req, { code: 'NOT_FOUND', message: 'Case not found.' }));
      const view = await supervisor.start(c, parsed.data.mode, parsed.data.fault);
      res.status(201).json(ok(req, view));
    } catch (err) {
      next(err);
    }
  });
  app.get('/api/runs', (req, res) => {
    const caseId = typeof req.query.caseId === 'string' && CASE_ID.test(req.query.caseId) ? req.query.caseId : undefined;
    res.json(ok(req, store.listRuns(caseId).map((r) => ({ id: r.id, caseId: r.caseId, mode: r.mode, status: r.status, decision: r.recommendation?.decision, createdAt: r.createdAt }))));
  });
  app.get('/api/runs/:id', (req, res, next) => {
    try {
      if (!RUN_ID.test(req.params.id!)) throw new NotFoundError('Run not found.');
      res.json(ok(req, supervisor.view(req.params.id!)));
    } catch (err) {
      next(err);
    }
  });
  app.post('/api/runs/:id/decision', async (req, res, next) => {
    try {
      if (!RUN_ID.test(req.params.id!)) throw new NotFoundError('Run not found.');
      const parsed = HumanDecisionSchema.safeParse(req.body);
      if (!parsed.success) return invalid(req, res, parsed.error);
      res.json(ok(req, await supervisor.decide(req.params.id!, parsed.data)));
    } catch (err) {
      next(err);
    }
  });

  const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (fs.existsSync(path.join(clientDist, 'index.html'))) {
    app.use(express.static(clientDist));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof NotFoundError) res.status(404).json(fail(req, { code: 'NOT_FOUND', message: err.message }));
    else if (err instanceof ConflictError) res.status(409).json(fail(req, { code: 'CONFLICT', message: err.message }));
    else if (err instanceof BadInputError) res.status(400).json(fail(req, { code: 'INVALID_REQUEST', message: err.message }));
    else if (typeof err === 'object' && err !== null && (err as { type?: string }).type === 'entity.parse.failed') res.status(400).json(fail(req, { code: 'INVALID_REQUEST', message: 'Request body must be valid JSON.' }));
    else if (typeof err === 'object' && err !== null && (err as { type?: string }).type === 'entity.too.large') res.status(413).json(fail(req, { code: 'INVALID_REQUEST', message: 'Request body is too large.' }));
    else {
      console.error(JSON.stringify({ requestId: req.requestId, event: 'unhandled', message: err instanceof Error ? err.message : String(err) }));
      res.status(500).json(fail(req, { code: 'INTERNAL', message: 'Something went wrong on our side.' }));
    }
  });
  return app;
}
