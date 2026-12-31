/**
 * Reviewer UI.
 *
 * Start with:
 *   cd frontend && npm run dev
 * Then open http://localhost:5173
 *
 * The page:
 *   1. Loads cases from GET /api/cases
 *   2. Starts a live review with POST /api/runs
 *   3. Shows each agent as it starts, finishes, and hands off
 *   4. Displays the execution trace, findings, reasons, and final outcome
 *   5. Lets a human record Approve or Reject when the policy requires it
 */
import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { AgentName, AgentResult, AutonomyMode, OnboardingCase, RunResult } from '../../backend/src/types';
import { AGENTS, CASE_GUIDE } from './agentCatalog';
import { api, streamRun } from './api';
import './style.css';

type Run = RunResult & { id: number };
type LiveState = {
  results: AgentResult[];
  active?: AgentName;
  retry?: number;
  handoff?: string;
};

const emptyCase = (): OnboardingCase => ({
  id: `C-${Date.now().toString().slice(-6)}`,
  profile: { name: '', dob: '', address: '' },
  idDocument: { name: '', dob: '', address: '' },
  addressProof: { address: '' },
  employer: '',
  risk: { pep: false, sanctionsHit: false, highRiskCountry: false },
});

function resultTone(result?: AgentResult, recommendation?: RunResult['recommendation']) {
  if (!result) return 'idle';
  if (result.status === 'failed') return 'bad';
  if (result.agent === 'Recommendation' && recommendation === 'REJECT') return 'bad';
  if (result.agent === 'Recommendation' && recommendation === 'REFER') return 'flag';
  if (result.findings.some((finding) => finding.severity === 'block')) return 'bad';
  if (result.findings.some((finding) => finding.severity === 'warn')) return 'flag';
  return 'good';
}

function resultLabel(
  result: AgentResult | undefined,
  recommendation: RunResult['recommendation'] | undefined,
  active: boolean,
  retry?: number,
) {
  if (active) return retry ? `Retry ${retry}/3` : 'Running';
  if (!result) return 'Waiting';
  if (result.status === 'failed') return 'Failed';
  if (result.agent === 'Recommendation' && recommendation) return recommendation;
  if (result.findings.some((finding) => finding.severity === 'block')) return 'Block';
  if (result.findings.some((finding) => finding.severity === 'warn')) return 'Review';
  return 'Pass';
}

function agentNote(result: AgentResult | undefined, run: Run | undefined, blurb: string, active: boolean) {
  if (active) return 'Working now. The next agent waits for this result.';
  if (!result) return blurb;
  if (result.status === 'failed') return `Failed after ${result.attempts} tries: ${result.error}`;
  if (result.summary) return result.summary;
  if (result.agent === 'Recommendation' && run) return run.narrative ?? run.reasons[0] ?? blurb;
  const notable = result.findings.find((finding) => finding.severity !== 'info') ?? result.findings[0];
  return notable?.evidence ?? blurb;
}

function App() {
  const [cases, setCases] = useState<OnboardingCase[]>([]);
  const [selected, setSelected] = useState<OnboardingCase>();
  const [draft, setDraft] = useState<OnboardingCase>(emptyCase);
  const [includeId, setIncludeId] = useState(true);
  const [includeAddress, setIncludeAddress] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [mode, setMode] = useState<AutonomyMode>('APPROVAL_REQUIRED');
  const [run, setRun] = useState<Run>();
  const [reviewer, setReviewer] = useState('');
  const [note, setNote] = useState('');
  const [decided, setDecided] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveState>({ results: [] });
  const [llmLabel, setLlmLabel] = useState('Rules only');

  const resultsByAgent = useMemo(() => {
    const map = new Map<AgentName, AgentResult>();
    for (const result of live.results) map.set(result.agent, result);
    for (const result of run?.results ?? []) map.set(result.agent, result);
    return map;
  }, [live.results, run]);

  async function guard(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function refreshCases(preferId?: string) {
    const next = (await api<OnboardingCase[]>('/api/cases'))
      .sort((left, right) => left.id.localeCompare(right.id, undefined, { numeric: true }));
    setCases(next);
    setSelected((current) => next.find((item) => item.id === (preferId ?? current?.id)) ?? next[0]);
  }

  useEffect(() => {
    guard(() => refreshCases());
    api<{ enabled: boolean; provider: string; model: string }>('/api/status')
      .then((status) => setLlmLabel(status.enabled ? `${status.provider} · ${status.model}` : 'Rules only'))
      .catch(() => setLlmLabel('Rules only'));
  }, []);

  const resetRun = () => {
    setRun(undefined);
    setLive({ results: [] });
    setDecided('');
    setNote('');
    setError('');
  };

  const review = () => guard(async () => {
    if (!selected) return;
    resetRun();

    await streamRun({ case: selected, mode }, (event, data) => {
      if (event === 'start') {
        const payload = data as { agent: AgentName };
        setLive((current) => ({ ...current, active: payload.agent, retry: undefined }));
      }
      if (event === 'retry') {
        const payload = data as { agent: AgentName; attempt: number };
        setLive((current) => ({ ...current, active: payload.agent, retry: payload.attempt }));
      }
      if (event === 'result') {
        const payload = data as { result: AgentResult };
        setLive((current) => ({
          ...current,
          active: undefined,
          retry: undefined,
          results: [...current.results.filter((item) => item.agent !== payload.result.agent), payload.result],
        }));
      }
      if (event === 'handoff') {
        const payload = data as { summary: string };
        setLive((current) => ({ ...current, handoff: payload.summary }));
      }
      if (event === 'done') {
        setRun(data as Run);
        setLive((current) => ({ ...current, active: undefined, handoff: undefined }));
      }
    });
  });

  const decide = (decision: 'APPROVE' | 'REJECT') => guard(async () => {
    await api(`/api/runs/${run!.id}/decision`, { decision, reviewer, note });
    setDecided(decision === 'APPROVE' ? 'Approved' : 'Rejected');
  });

  const createCase = (event: FormEvent) => {
    event.preventDefault();
    guard(async () => {
      const payload: OnboardingCase = {
        ...draft,
        idDocument: includeId ? draft.idDocument : null,
        addressProof: includeAddress ? draft.addressProof : null,
      };
      const saved = await api<OnboardingCase>('/api/cases', payload);
      await refreshCases(saved.id);
      resetRun();
      setDraft(emptyCase());
      setShowCreate(false);
    });
  };

  const uploadCase = (file: File | undefined) => {
    if (!file) return;
    guard(async () => {
      const parsed = JSON.parse(await file.text());
      const saved = await api<OnboardingCase | OnboardingCase[]>('/api/cases/upload', parsed);
      const first = Array.isArray(saved) ? saved[0] : saved;
      await refreshCases(first.id);
      resetRun();
    });
  };

  const risks = selected
    ? [
        selected.risk.pep && 'PEP',
        selected.risk.sanctionsHit && 'Sanctions',
        selected.risk.highRiskCountry && 'High-risk country',
      ].filter(Boolean).join(', ') || 'None'
    : '';

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>Onboarding reviewer</h1>
          <p>Supervisor runs 4 agents, then a human or policy records the action. Explanations: {llmLabel}.</p>
        </div>
        {selected && (
          <div className="run-controls">
            <select value={mode} disabled={busy} onChange={(event) => { setMode(event.target.value as AutonomyMode); resetRun(); }}>
              <option value="APPROVAL_REQUIRED">Human approval</option>
              <option value="EXCEPTION_ONLY">Review on exception</option>
            </select>
            <button className="primary" disabled={busy} onClick={review}>{busy ? 'Running…' : 'Run review'}</button>
          </div>
        )}
      </header>

      {error && <p className="banner" role="alert">{error}</p>}

      <div className="shell">
        <aside className="sidebar">
          <div className="side-head">
            <strong>Cases</strong>
            <label className="file">
              Upload
              <input type="file" accept="application/json" disabled={busy} onChange={(event) => uploadCase(event.target.files?.[0])} />
            </label>
          </div>
          <div className="case-list">
            {cases.map((item) => (
              <button
                key={item.id}
                className="case-item"
                disabled={busy}
                aria-pressed={selected?.id === item.id}
                onClick={() => { setSelected(item); resetRun(); }}
              >
                <strong>{item.id}</strong>
                <span>{CASE_GUIDE[item.id] ?? item.profile.name}</span>
              </button>
            ))}
          </div>
          <button className="ghost" type="button" onClick={() => setShowCreate(true)}>New case</button>
        </aside>

        <main className="board">
          {selected && (
            <section className="case-strip">
              <div><span>Customer</span><strong>{selected.profile.name}</strong></div>
              <div><span>DOB</span><strong>{selected.profile.dob}</strong></div>
              <div><span>Address</span><strong>{selected.profile.address}</strong></div>
              <div><span>Employer</span><strong>{selected.employer || 'Missing'}</strong></div>
              <div><span>ID</span><strong>{selected.idDocument ? 'Present' : 'Missing'}</strong></div>
              <div><span>Address proof</span><strong>{selected.addressProof ? 'Present' : 'Missing'}</strong></div>
              <div><span>Risk</span><strong>{risks}</strong></div>
            </section>
          )}

          <section className="agents" aria-label="Agents">
            {AGENTS.map((agent) => {
              const result = resultsByAgent.get(agent.name);
              const active = live.active === agent.name;
              return (
                <article key={agent.name} className={`agent ${active ? 'running' : resultTone(result, run?.recommendation)}`}>
                  <header>
                    <span>{agent.step}</span>
                    <strong>{agent.title}</strong>
                    <em>{resultLabel(result, run?.recommendation, active, live.retry)}</em>
                  </header>
                  <p>{agentNote(result, run, agent.blurb, active)}</p>
                </article>
              );
            })}
          </section>

          <section className="outcome" aria-live="polite">
            {live.handoff ? (
              <p className="handoff">{live.handoff}</p>
            ) : !run ? (
              <p className="muted">Run the review to watch each agent finish, then pass its findings to the next.</p>
            ) : (
              <>
                <div className="outcome-head">
                  <strong className={`pill ${run.recommendation.toLowerCase()}`}>{run.recommendation}</strong>
                  <span>{run.status === 'AUTO_APPROVED' ? 'Auto-approved by policy' : decided ? `${decided} by ${reviewer}` : 'Waiting for a human decision'}</span>
                </div>
                {run.narrative && <p className="narrative">{run.narrative}</p>}
                <p className="muted">{run.policyNote}</p>
                {run.reasons.length > 0 && (
                  <ul className="reasons">
                    {run.reasons.map((reason, index) => <li key={`${index}-${reason}`}>{reason}</li>)}
                  </ul>
                )}
                {run.status !== 'AUTO_APPROVED' && !decided && (
                  <div className="decision">
                    <input placeholder="Reviewer name" value={reviewer} onChange={(event) => setReviewer(event.target.value)} />
                    <input placeholder="Decision reason" value={note} onChange={(event) => setNote(event.target.value)} />
                    <button className="primary" disabled={busy || !reviewer || !note} onClick={() => decide('APPROVE')}>Approve</button>
                    <button disabled={busy || !reviewer || !note} onClick={() => decide('REJECT')}>Reject</button>
                  </div>
                )}
              </>
            )}
          </section>

          {(live.results.length > 0 || run) && (
            <section className="trace" aria-label="Execution trace">
              <strong>Execution trace</strong>
              <table>
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>Findings</th>
                  </tr>
                </thead>
                <tbody>
                  {(run?.results ?? live.results).map((result) => (
                    <tr key={result.agent}>
                      <td>{result.agent}</td>
                      <td>{result.status}</td>
                      <td>{result.attempts}</td>
                      <td>
                        {result.status === 'failed'
                          ? result.error
                          : result.findings.length
                            ? result.findings.map((finding) => `${finding.code} (${finding.severity}): ${finding.evidence}`).join(' · ')
                            : result.agent === 'Recommendation' && run
                              ? `${run.recommendation}: ${run.reasons.join(' · ')}`
                              : 'No findings'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </main>
      </div>

      {showCreate && (
        <div className="modal" role="dialog" aria-labelledby="create-title">
          <form onSubmit={createCase} className="dialog">
            <div className="side-head">
              <h2 id="create-title">New synthetic case</h2>
              <button type="button" onClick={() => setShowCreate(false)}>Close</button>
            </div>
            <div className="form-grid">
              <label>Case ID<input required value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value })} /></label>
              <label>Name<input required value={draft.profile.name} onChange={(event) => setDraft({ ...draft, profile: { ...draft.profile, name: event.target.value } })} /></label>
              <label>DOB<input required type="date" value={draft.profile.dob} onChange={(event) => setDraft({ ...draft, profile: { ...draft.profile, dob: event.target.value } })} /></label>
              <label>Address<input required value={draft.profile.address} onChange={(event) => setDraft({ ...draft, profile: { ...draft.profile, address: event.target.value } })} /></label>
              <label>Employer<input value={draft.employer} onChange={(event) => setDraft({ ...draft, employer: event.target.value })} /></label>
              <label className="check"><input type="checkbox" checked={includeId} onChange={(event) => setIncludeId(event.target.checked)} /> ID document</label>
              {includeId && draft.idDocument && (
                <>
                  <label>ID name<input required value={draft.idDocument.name} onChange={(event) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, name: event.target.value } })} /></label>
                  <label>ID DOB<input required type="date" value={draft.idDocument.dob} onChange={(event) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, dob: event.target.value } })} /></label>
                  <label>ID address<input required value={draft.idDocument.address} onChange={(event) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, address: event.target.value } })} /></label>
                </>
              )}
              <label className="check"><input type="checkbox" checked={includeAddress} onChange={(event) => setIncludeAddress(event.target.checked)} /> Address proof</label>
              {includeAddress && draft.addressProof && (
                <label>Proof address<input required value={draft.addressProof.address} onChange={(event) => setDraft({ ...draft, addressProof: { address: event.target.value } })} /></label>
              )}
              <label className="check"><input type="checkbox" checked={draft.risk.pep} onChange={(event) => setDraft({ ...draft, risk: { ...draft.risk, pep: event.target.checked } })} /> PEP</label>
              <label className="check"><input type="checkbox" checked={draft.risk.sanctionsHit} onChange={(event) => setDraft({ ...draft, risk: { ...draft.risk, sanctionsHit: event.target.checked } })} /> Sanctions</label>
              <label className="check"><input type="checkbox" checked={draft.risk.highRiskCountry} onChange={(event) => setDraft({ ...draft, risk: { ...draft.risk, highRiskCountry: event.target.checked } })} /> High-risk country</label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.simulateFailure === 'IdentityConsistency'}
                  onChange={(event) => setDraft({ ...draft, simulateFailure: event.target.checked ? 'IdentityConsistency' : undefined })}
                />
                Simulate identity failure
              </label>
            </div>
            <button className="primary" disabled={busy} type="submit">Save case</button>
          </form>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
