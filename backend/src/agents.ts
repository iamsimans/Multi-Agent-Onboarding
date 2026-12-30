import type { Agent, AgentResult, Finding, Recommendation } from './types.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const block = (code: string, evidence: string): Finding => ({ code, severity: 'block', evidence });
const warn = (code: string, evidence: string): Finding => ({ code, severity: 'warn', evidence });

export const agents: Agent[] = [
  { name: 'DocHawk', goal: 'Find missing documents and fields', async run(c) {
    const f: Finding[] = [];
    if (!c.idDocument) f.push(warn('MISSING_ID', 'No identity document'));
    if (!c.addressProof) f.push(warn('MISSING_ADDRESS_PROOF', 'No address proof'));
    if (!c.employer.trim()) f.push(warn('MISSING_EMPLOYER', 'Employer is empty'));
    return f;
  } },
  { name: 'TwinCheck', goal: 'Compare identity details across documents', async run(c) {
    const f: Finding[] = [];
    const id = c.idDocument;
    if (id && !same(id.name, c.profile.name)) f.push(warn('NAME_MISMATCH', `${c.profile.name} vs ${id.name}`));
    if (id && id.dob !== c.profile.dob) f.push(warn('DOB_MISMATCH', `${c.profile.dob} vs ${id.dob}`));
    if (c.addressProof && !same(c.addressProof.address, c.profile.address))
      f.push(warn('ADDRESS_MISMATCH', 'Proof address differs from profile'));
    return f;
  } },
  { name: 'RiskRadar', goal: 'Flag basic risk indicators', async run(c) {
    const f: Finding[] = [];
    if (c.risk.sanctionsHit) f.push(block('SANCTIONS_HIT', 'Synthetic sanctions match'));
    if (c.risk.pep) f.push(warn('PEP', 'Politically exposed person'));
    if (c.risk.highRiskCountry) f.push(warn('HIGH_RISK_COUNTRY', 'High-risk country link'));
    return f;
  } },
];

/** Verdict: rules decide, so the outcome is repeatable. It recommends and never executes. */
export function verdict(results: AgentResult[]): { recommendation: Recommendation; reasons: string[] } {
  const findings = results.flatMap(r => r.findings);
  const reasons = [
    ...results.filter(r => r.status === 'failed').map(r => `${r.agent} failed: ${r.error}`),
    ...findings.map(f => `${f.code}: ${f.evidence}`),
  ];
  if (findings.some(f => f.severity === 'block')) return { recommendation: 'REJECT', reasons };
  if (reasons.length) return { recommendation: 'REFER', reasons };
  return { recommendation: 'APPROVE', reasons: ['All checks passed'] };
}
