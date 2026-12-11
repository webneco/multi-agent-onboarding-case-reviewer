import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditEvent, AuditEventType, CaseSummary, OnboardingCase, RunState } from '@reviewer/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');
export const GENESIS = '0'.repeat(64);

export function eventHash(prev: string, e: { seq: number; at: string; type: string; actor: string; data: unknown }): string {
  return crypto.createHash('sha256').update(`${prev}|${e.seq}|${e.at}|${e.type}|${e.actor}|${JSON.stringify(e.data)}`).digest('hex');
}

export class Store {
  readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(schema);
  }

  upsertCase(c: OnboardingCase, source: 'sample' | 'uploaded', at: string): void {
    this.db.prepare('INSERT INTO cases (id, source, case_json, created_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET case_json = excluded.case_json WHERE cases.source = ?').run(c.id, source, JSON.stringify(c), at, source);
  }
  getCase(id: string): OnboardingCase | undefined {
    const r = this.db.prepare('SELECT case_json FROM cases WHERE id = ?').get(id) as { case_json: string } | undefined;
    return r ? (JSON.parse(r.case_json) as OnboardingCase) : undefined;
  }
  caseSource(id: string): 'sample' | 'uploaded' | undefined {
    return (this.db.prepare('SELECT source FROM cases WHERE id = ?').get(id) as { source: 'sample' | 'uploaded' } | undefined)?.source;
  }
  listCases(): CaseSummary[] {
    return (this.db.prepare('SELECT id, source, case_json FROM cases ORDER BY source DESC, id').all() as { id: string; source: 'sample' | 'uploaded'; case_json: string }[]).map((r) => {
      const c = JSON.parse(r.case_json) as OnboardingCase;
      return { id: r.id, title: c.title, applicantType: c.applicantType, source: r.source };
    });
  }

  saveRun(run: RunState): void {
    this.db
      .prepare('INSERT INTO runs (id, case_id, mode, status, state_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, state_json = excluded.state_json, updated_at = excluded.updated_at')
      .run(run.id, run.caseId, run.mode, run.status, JSON.stringify(run), run.createdAt, run.updatedAt);
  }
  getRun(id: string): RunState | undefined {
    const r = this.db.prepare('SELECT state_json FROM runs WHERE id = ?').get(id) as { state_json: string } | undefined;
    return r ? (JSON.parse(r.state_json) as RunState) : undefined;
  }
  listRuns(caseId?: string): RunState[] {
    const rows = (caseId ? this.db.prepare('SELECT state_json FROM runs WHERE case_id = ? ORDER BY created_at DESC LIMIT 30').all(caseId) : this.db.prepare('SELECT state_json FROM runs ORDER BY created_at DESC LIMIT 30').all()) as { state_json: string }[];
    return rows.map((r) => JSON.parse(r.state_json) as RunState);
  }

  appendEvent(runId: string, type: AuditEventType, actor: string, data: Record<string, unknown>, at: string): AuditEvent {
    return this.db.transaction(() => {
      const last = this.db.prepare('SELECT seq, hash FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as { seq: number; hash: string } | undefined;
      const seq = (last?.seq ?? 0) + 1;
      const prevHash = last?.hash ?? GENESIS;
      const hash = eventHash(prevHash, { seq, at, type, actor, data });
      this.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?)').run(runId, seq, at, type, actor, JSON.stringify(data), prevHash, hash);
      return { seq, at, type, actor, data, prevHash, hash };
    })();
  }
  events(runId: string): AuditEvent[] {
    return (this.db.prepare('SELECT seq, at, type, actor, data_json, prev_hash, hash FROM events WHERE run_id = ? ORDER BY seq').all(runId) as { seq: number; at: string; type: AuditEventType; actor: string; data_json: string; prev_hash: string; hash: string }[]).map((r) => ({
      seq: r.seq,
      at: r.at,
      type: r.type,
      actor: r.actor,
      data: JSON.parse(r.data_json) as Record<string, unknown>,
      prevHash: r.prev_hash,
      hash: r.hash,
    }));
  }
}

/** Recomputes the chain. Any edited, removed or reordered event makes this false. */
export function verifyChain(events: AuditEvent[]): boolean {
  let prev = GENESIS;
  for (const [i, e] of events.entries()) {
    if (e.seq !== i + 1 || e.prevHash !== prev || e.hash !== eventHash(prev, e)) return false;
    prev = e.hash;
  }
  return true;
}
