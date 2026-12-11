import { useCallback, useEffect, useState } from 'react';
import type { AgentDescriptor, AutonomyMode, CaseSummary, Decision, Fault, OnboardingCase, RunView } from '@reviewer/shared';
import { ApiCallError, decide, getAgents, getCase, listCases, startRun, uploadCase } from './api';
import { CasePanel } from './components/CasePanel';
import { RunPanel } from './components/RunView';

const FAULTS: { value: string; label: string }[] = [
  { value: '', label: 'None' },
  { value: 'risk:flaky', label: 'Risk agent fails once, then recovers' },
  { value: 'identity:throw', label: 'Identity agent keeps failing' },
  { value: 'completeness:invalid_output', label: 'Completeness agent returns invalid output' },
  { value: 'risk:timeout', label: 'Risk agent times out' },
  { value: 'recommendation:throw', label: 'Recommendation agent keeps failing' },
];

const msg = (e: unknown) => (e instanceof ApiCallError ? [e.error.message, ...(e.error.issues ?? []).map((i) => `${i.path}: ${i.message}`)].join(' | ') : 'Something went wrong.');

export function App() {
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [agents, setAgents] = useState<AgentDescriptor[]>([]);
  const [faultsOn, setFaultsOn] = useState(false);
  const [selected, setSelected] = useState<string>('');
  const [detail, setDetail] = useState<OnboardingCase | null>(null);
  const [mode, setMode] = useState<AutonomyMode>('human_approval_required');
  const [fault, setFault] = useState('');
  const [view, setView] = useState<RunView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decisionError, setDecisionError] = useState('');
  const [uploadMsg, setUploadMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const list = await listCases();
    setCases(list);
    return list;
  }, []);

  useEffect(() => {
    refresh()
      .then((l) => l[0] && setSelected(l[0].id))
      .catch((e) => setError(msg(e)));
    getAgents().then((a) => {
      setAgents(a.agents);
      setFaultsOn(a.config.faultInjection);
    }).catch(() => undefined);
  }, [refresh]);

  useEffect(() => {
    if (!selected) return;
    setView(null);
    setError('');
    getCase(selected).then(setDetail).catch((e) => setError(msg(e)));
  }, [selected]);

  const run = async () => {
    setBusy(true);
    setError('');
    setDecisionError('');
    try {
      const [agent, type] = fault ? fault.split(':') : [];
      setView(await startRun(selected, mode, fault ? ({ agent, type } as Fault) : undefined));
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const onDecide = async (input: { choice: 'accept' | 'override'; overrideTo?: Decision; reviewer: string; note: string }) => {
    if (!view) return;
    setBusy(true);
    setDecisionError('');
    try {
      setView(await decide(view.run.id, input));
    } catch (e) {
      setDecisionError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadMsg(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const res = await uploadCase(parsed);
      await refresh();
      setSelected(res.id);
      setUploadMsg({ ok: true, text: `Case ${res.id} uploaded.` });
    } catch (e) {
      setUploadMsg({ ok: false, text: e instanceof SyntaxError ? 'That file is not valid JSON.' : msg(e) });
    }
  };

  const downloadTemplate = () => {
    if (!detail) return;
    const blob = new Blob([JSON.stringify({ ...detail, id: 'MY-CASE-1', title: 'My synthetic case' }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'case-template.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="layout">
      <aside className="side">
        <h1>Onboarding Case Reviewer</h1>
        <p className="muted">Specialised agents review a synthetic onboarding case under a supervisor. You choose how much autonomy they get.</p>
        <h2>Cases</h2>
        <ul className="cases">
          {cases.map((c) => (
            <li key={c.id}>
              <button type="button" className={selected === c.id ? 'active' : ''} onClick={() => setSelected(c.id)}>
                <strong>{c.id}</strong>
                <span>{c.title}</span>
                <span className="muted small">
                  {c.applicantType} | {c.source}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <h2>Upload a case</h2>
        <input type="file" accept="application/json,.json" onChange={(e) => void onUpload(e.target.files?.[0])} aria-label="Upload case JSON" />
        <button type="button" className="ghost" onClick={downloadTemplate} disabled={!detail}>
          Download the selected case as a template
        </button>
        {uploadMsg && <p className={uploadMsg.ok ? 'ok small' : 'bad small'} role="status">{uploadMsg.text}</p>}
      </aside>

      <main className="main">
        {error && <div className="error" role="alert">{error}</div>}
        {detail && <CasePanel c={detail} />}

        {detail && (
          <section className="card controls">
            <h3>Run the review</h3>
            <fieldset>
              <legend>Autonomy mode</legend>
              <label className="radio">
                <input type="radio" name="mode" checked={mode === 'human_approval_required'} onChange={() => setMode('human_approval_required')} />
                <span>
                  <strong>1. Human approval required</strong>
                  <span className="muted"> Agents recommend. A person approves every case before anything is executed.</span>
                </span>
              </label>
              <label className="radio">
                <input type="radio" name="mode" checked={mode === 'exception_only'} onChange={() => setMode('exception_only')} />
                <span>
                  <strong>2. Human review only on exception</strong>
                  <span className="muted"> Clean, high confidence approvals run automatically. Rejections, referrals, conditions and failures go to a person.</span>
                </span>
              </label>
            </fieldset>
            {faultsOn && (
              <label className="inline">
                Simulate a failure
                <select value={fault} onChange={(e) => setFault(e.target.value)}>
                  {FAULTS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="primary" onClick={() => void run()} disabled={busy || !selected}>
              {busy && !view ? 'Running agents...' : 'Run review'}
            </button>
          </section>
        )}

        {view && <RunPanel view={view} agents={agents} onDecide={onDecide} busy={busy} error={decisionError} />}
      </main>
    </div>
  );
}
