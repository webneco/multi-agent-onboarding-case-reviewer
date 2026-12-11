import { useState } from 'react';
import type { AgentDescriptor, AuditEvent, Decision, RunView as RunViewData, StepRecord } from '@reviewer/shared';

const STATUS_LABEL: Record<string, string> = { RUNNING: 'Running', AWAITING_APPROVAL: 'Awaiting human approval', ESCALATED: 'Escalated to a human', COMPLETED: 'Completed', FAILED: 'Failed' };
const sev = (s: string) => `sev ${s}`;

function Findings({ step }: { step: StepRecord }) {
  const o = step.output;
  if (!o || o.agent === 'recommendation') return null;
  return (
    <ul className="findings">
      {o.findings.map((f, i) => (
        <li key={i}>
          <span className={sev(f.severity)}>{f.severity}</span> {f.message}
        </li>
      ))}
    </ul>
  );
}

function StepSummary({ step }: { step: StepRecord }) {
  const o = step.output;
  if (!o) return null;
  if (o.agent === 'completeness') return <p className="muted">Pack {o.status}. Missing: {o.missing.join(', ') || 'none'}. Expired: {o.expired.join(', ') || 'none'}.{o.invalid.length > 0 && ` Invalid dates: ${o.invalid.join(', ')}.`}</p>;
  if (o.agent === 'identity')
    return (
      <table className="mini">
        <tbody>
          {o.checks.map((c) => (
            <tr key={c.field}>
              <td>{c.field}</td>
              <td>
                <span className={`chk ${c.status}`}>{c.status.replace('_', ' ')}</span>
              </td>
              <td className="muted">
                {c.declared} | {c.observed}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  if (o.agent === 'risk')
    return (
      <p>
        Score <strong>{o.score}/100</strong> ({o.level}){o.hardStop ? ' - hard stop' : ''}
      </p>
    );
  return null;
}

function EventLine({ e }: { e: AuditEvent }) {
  const interesting = Object.entries(e.data).filter(([, v]) => v !== null && v !== undefined);
  return (
    <li className={`ev ${e.type.toLowerCase()}`}>
      <span className="seq">{e.seq}</span>
      <span className="type">{e.type}</span>
      <span className="actor">{e.actor}</span>
      <span className="data muted">
        {interesting
          .slice(0, 4)
          .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
          .join('  ')
          .slice(0, 180)}
      </span>
    </li>
  );
}

interface Props {
  view: RunViewData;
  agents: AgentDescriptor[];
  onDecide: (input: { choice: 'accept' | 'override'; overrideTo?: Decision; reviewer: string; note: string }) => Promise<void>;
  busy: boolean;
  error: string;
}

export function RunPanel({ view, agents, onDecide, busy, error }: Props) {
  const { run, events, chainValid } = view;
  const rec = run.recommendation;
  const [reviewer, setReviewer] = useState('');
  const [note, setNote] = useState('');
  const [override, setOverride] = useState<Decision | ''>('');
  const needsHuman = run.status === 'AWAITING_APPROVAL' || run.status === 'ESCALATED';

  return (
    <section className="card">
      <div className="run-head">
        <h3>Review run</h3>
        <span className={`pill ${run.status.toLowerCase()}`}>{STATUS_LABEL[run.status]}</span>
        <span className={`pill ${chainValid ? 'ok' : 'bad'}`} title="Hash chain of the audit trail recomputed on read">
          Audit trail {chainValid ? 'verified' : 'BROKEN'}
        </span>
      </div>
      <p className="muted">
        Mode: {run.mode === 'human_approval_required' ? 'Human approval required' : 'Human review only on exception'}
        {run.fault && ` | Injected fault: ${run.fault.type} on ${run.fault.agent}`}
      </p>

      <h4>Workflow</h4>
      <div className="stages">
        {(['completeness', 'identity', 'risk'] as const).map((id) => (
          <StepCard key={id} step={run.steps.find((s) => s.agent === id)!} agent={agents.find((a) => a.id === id)} />
        ))}
        <div className="arrow">then</div>
        <StepCard step={run.steps.find((s) => s.agent === 'recommendation')!} agent={agents.find((a) => a.id === 'recommendation')} />
      </div>

      {rec && (
        <div className={`rec ${rec.decision}`}>
          <div className="rec-head">
            <span className="decision">{rec.decision.toUpperCase()}</span>
            <span>confidence {Math.round(rec.confidence * 100)}%</span>
            {rec.degraded && <span className="pill bad">degraded analysis</span>}
            <span className="muted">advisory only, nothing has been executed by this recommendation</span>
          </div>
          <p>{rec.explanation}</p>
          <h4>Basis</h4>
          <ul>
            {rec.reasons.map((r, i) => (
              <li key={i}>
                <span className="tag">{r.agent}</span> {r.message}
              </li>
            ))}
          </ul>
          {rec.conditions.length > 0 && (
            <>
              <h4>Conditions</h4>
              <ul>
                {rec.conditions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {run.disposition && (
        <div className="gate">
          <strong>Policy gate:</strong> {run.disposition.route === 'auto' ? 'automatic execution allowed' : 'a human must decide'}
          <ul>
            {run.disposition.rationale.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}

      {needsHuman && rec && (
        <form
          className="decision-form"
          onSubmit={(e) => {
            e.preventDefault();
            void onDecide(override ? { choice: 'override', overrideTo: override, reviewer, note } : { choice: 'accept', reviewer, note });
          }}
        >
          <h4>Human decision</h4>
          <label>
            Reviewer name
            <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} minLength={2} maxLength={60} required />
          </label>
          <label>
            Decision
            <select value={override} onChange={(e) => setOverride(e.target.value as Decision | '')}>
              <option value="">Accept recommendation ({rec.decision})</option>
              {(['approve', 'refer', 'reject'] as Decision[])
                .filter((d) => d !== rec.decision)
                .map((d) => (
                  <option key={d} value={d}>
                    Override to {d}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Note {override && <span className="muted">(required when overriding)</span>}
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={Boolean(override)} minLength={override ? 5 : 0} />
          </label>
          {error && <p className="bad" role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={busy || reviewer.trim().length < 2}>
            {busy ? 'Submitting...' : 'Record decision and execute'}
          </button>
        </form>
      )}

      {run.action && (
        <div className="action">
          <strong>Action executed:</strong> {run.action.type.replace(/_/g, ' ')} authorised by {run.action.authorization.kind === 'human' ? `human (${run.action.authorization.ref})` : 'automatic policy'}.
          {run.humanDecision && run.humanDecision.choice === 'override' && (
            <p className="muted">
              Overrode {run.humanDecision.recommended} with {run.humanDecision.finalDecision}: {run.humanDecision.note}
            </p>
          )}
        </div>
      )}

      <h4>Execution trace and audit trail</h4>
      <ol className="trace">
        {events.map((e) => (
          <EventLine key={e.seq} e={e} />
        ))}
      </ol>
    </section>
  );
}

function StepCard({ step, agent }: { step: StepRecord; agent?: AgentDescriptor }) {
  return (
    <div className={`step ${step.status}`}>
      <div className="step-head">
        <strong>{agent?.name ?? step.agent}</strong>
        <span className={`pill ${step.status}`}>
          {step.status}
          {step.attempts > 1 ? ` (${step.attempts} attempts)` : ''}
        </span>
      </div>
      <p className="muted small">{agent?.goal}</p>
      {step.error && (
        <p className="bad small">
          {step.error.kind}: {step.error.message}
        </p>
      )}
      <StepSummary step={step} />
      <Findings step={step} />
    </div>
  );
}
