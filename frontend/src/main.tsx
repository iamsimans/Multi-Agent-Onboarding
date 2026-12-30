import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { AgentResult, AutonomyMode, OnboardingCase, RunResult } from '../../backend/src/types';
import './style.css';

type Run = RunResult & { id: number };

const emptyCase = (): OnboardingCase => ({
  id: `C-${Date.now().toString().slice(-6)}`,
  profile: { name: '', dob: '', address: '' },
  idDocument: { name: '', dob: '', address: '' },
  addressProof: { address: '' },
  employer: '',
  risk: { pep: false, sanctionsHit: false, highRiskCountry: false },
});

async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}). Check the API and database.`);
  return data as T;
}

function statusClass(result: AgentResult) {
  if (result.status === 'failed') return 'bad';
  if (result.findings.some((f) => f.severity === 'block')) return 'bad';
  if (result.findings.some((f) => f.severity === 'warn')) return 'flag';
  return 'good';
}

function App() {
  const [cases, setCases] = useState<OnboardingCase[]>([]);
  const [selected, setSelected] = useState<OnboardingCase>();
  const [draft, setDraft] = useState<OnboardingCase>(emptyCase);
  const [includeId, setIncludeId] = useState(true);
  const [includeAddress, setIncludeAddress] = useState(true);
  const [mode, setMode] = useState<AutonomyMode>('APPROVAL_REQUIRED');
  const [run, setRun] = useState<Run>();
  const [reviewer, setReviewer] = useState('');
  const [note, setNote] = useState('');
  const [decided, setDecided] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedSummary = useMemo(() => selected, [selected]);

  async function guard(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await task(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function refreshCases(preferId?: string) {
    const next = await api<OnboardingCase[]>('/api/cases');
    setCases(next);
    if (preferId) setSelected(next.find((c) => c.id === preferId) ?? next[0]);
  }

  useEffect(() => { guard(() => refreshCases()); }, []);

  const resetRun = () => { setRun(undefined); setDecided(''); setNote(''); setError(''); };

  const review = () => guard(async () => {
    if (!selected) return;
    resetRun();
    setRun(await api<Run>('/api/runs', { case: selected, mode }));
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

  return (
    <main>
      <header>
        <p className="eyebrow">Synthetic banking data only</p>
        <h1>Multi-agent onboarding case reviewer</h1>
        <p>Four specialist agents review a case, pass typed findings to a supervisor, and return a recommendation. Agents never open or reject an account themselves.</p>
      </header>

      {error && <p role="alert">{error}</p>}

      <section>
        <h2>1. Choose a case</h2>
        <nav aria-label="Cases">
          {cases.map((c) => (
            <button key={c.id} disabled={busy} aria-pressed={selected?.id === c.id} onClick={() => { setSelected(c); resetRun(); }}>
              {c.id}
            </button>
          ))}
        </nav>
        <label className="upload">
          Upload synthetic JSON
          <input type="file" accept="application/json" disabled={busy} onChange={(e) => uploadCase(e.target.files?.[0])} />
        </label>
      </section>

      <section>
        <h2>Create a synthetic case</h2>
        <form onSubmit={createCase} className="grid">
          <label>Case ID<input required value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value })} /></label>
          <label>Customer name<input required value={draft.profile.name} onChange={(e) => setDraft({ ...draft, profile: { ...draft.profile, name: e.target.value } })} /></label>
          <label>Date of birth<input required type="date" value={draft.profile.dob} onChange={(e) => setDraft({ ...draft, profile: { ...draft.profile, dob: e.target.value } })} /></label>
          <label>Profile address<input required value={draft.profile.address} onChange={(e) => setDraft({ ...draft, profile: { ...draft.profile, address: e.target.value } })} /></label>
          <label>Employer<input value={draft.employer} onChange={(e) => setDraft({ ...draft, employer: e.target.value })} /></label>
          <label className="check"><input type="checkbox" checked={includeId} onChange={(e) => setIncludeId(e.target.checked)} /> Include identity document</label>
          {includeId && draft.idDocument && (
            <>
              <label>ID name<input required value={draft.idDocument.name} onChange={(e) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, name: e.target.value } })} /></label>
              <label>ID date of birth<input required type="date" value={draft.idDocument.dob} onChange={(e) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, dob: e.target.value } })} /></label>
              <label>ID address<input required value={draft.idDocument.address} onChange={(e) => setDraft({ ...draft, idDocument: { ...draft.idDocument!, address: e.target.value } })} /></label>
            </>
          )}
          <label className="check"><input type="checkbox" checked={includeAddress} onChange={(e) => setIncludeAddress(e.target.checked)} /> Include address proof</label>
          {includeAddress && draft.addressProof && (
            <label>Proof address<input required value={draft.addressProof.address} onChange={(e) => setDraft({ ...draft, addressProof: { address: e.target.value } })} /></label>
          )}
          <label className="check"><input type="checkbox" checked={draft.risk.pep} onChange={(e) => setDraft({ ...draft, risk: { ...draft.risk, pep: e.target.checked } })} /> PEP</label>
          <label className="check"><input type="checkbox" checked={draft.risk.sanctionsHit} onChange={(e) => setDraft({ ...draft, risk: { ...draft.risk, sanctionsHit: e.target.checked } })} /> Sanctions hit</label>
          <label className="check"><input type="checkbox" checked={draft.risk.highRiskCountry} onChange={(e) => setDraft({ ...draft, risk: { ...draft.risk, highRiskCountry: e.target.checked } })} /> High-risk country</label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.simulateFailure === 'IdentityConsistency'}
              onChange={(e) => setDraft({ ...draft, simulateFailure: e.target.checked ? 'IdentityConsistency' : undefined })}
            />
            Simulate identity-agent failure
          </label>
          <button className="primary" disabled={busy} type="submit">Save case</button>
        </form>
      </section>

      {selectedSummary && (
        <section>
          <h2>2. Review {selectedSummary.id}</h2>
          <dl>
            <div><dt>Customer</dt><dd>{selectedSummary.profile.name}</dd></div>
            <div><dt>Date of birth</dt><dd>{selectedSummary.profile.dob}</dd></div>
            <div><dt>Address</dt><dd>{selectedSummary.profile.address}</dd></div>
            <div><dt>Employer</dt><dd>{selectedSummary.employer || 'Not provided'}</dd></div>
            <div><dt>Identity document</dt><dd>{selectedSummary.idDocument ? `${selectedSummary.idDocument.name}, ${selectedSummary.idDocument.dob}` : 'Missing'}</dd></div>
            <div><dt>Address proof</dt><dd>{selectedSummary.addressProof?.address ?? 'Missing'}</dd></div>
            <div><dt>Risk indicators</dt><dd>
              {[
                selectedSummary.risk.pep && 'PEP',
                selectedSummary.risk.sanctionsHit && 'Sanctions hit',
                selectedSummary.risk.highRiskCountry && 'High-risk country',
              ].filter(Boolean).join(', ') || 'None'}
            </dd></div>
          </dl>
          <details><summary>Full case data</summary><pre>{JSON.stringify(selectedSummary, null, 2)}</pre></details>
          <label>Autonomy
            <select value={mode} disabled={busy} onChange={(e) => { setMode(e.target.value as AutonomyMode); resetRun(); }}>
              <option value="APPROVAL_REQUIRED">Human approval required</option>
              <option value="EXCEPTION_ONLY">Human review only on exception</option>
            </select>
          </label>
          <button className="primary" disabled={busy} onClick={review}>Run agent review</button>
        </section>
      )}

      {run && (
        <section aria-live="polite">
          <h2>3. Execution trace</h2>
          <ol>
            {run.results.map((result) => (
              <li key={result.agent} className={statusClass(result)}>
                <strong>{result.agent}</strong>
                <div>{result.goal}</div>
                <div>
                  {result.status === 'failed' ? `Failed: ${result.error}` : 'Completed'}
                  {' '}· attempts: {result.attempts}
                </div>
                {result.findings.map((finding) => (
                  <div key={`${result.agent}-${finding.code}`}>{finding.severity.toUpperCase()} · {finding.code}: {finding.evidence}</div>
                ))}
              </li>
            ))}
          </ol>
          <h2>Recommendation: {run.recommendation}</h2>
          <ul>{run.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
          <p>{run.policyNote}</p>
          {run.status === 'AUTO_APPROVED' ? (
            <p>Policy recorded an automatic approval because this was a clean exception-only run.</p>
          ) : decided ? (
            <p>{decided} by {reviewer}.</p>
          ) : (
            <div>
              <label>Your name<input value={reviewer} onChange={(e) => setReviewer(e.target.value)} /></label>
              <label>Reason for decision<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
              <button disabled={busy || !reviewer || !note} onClick={() => decide('APPROVE')}>Approve</button>
              <button disabled={busy || !reviewer || !note} onClick={() => decide('REJECT')}>Reject</button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
