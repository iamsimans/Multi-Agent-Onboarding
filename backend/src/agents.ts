import type {
  AgentName,
  AgentResult,
  Finding,
  OnboardingCase,
  RecommendationOutput,
} from './types.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const info = (code: string, evidence: string): Finding => ({ code, severity: 'info', evidence });
const warn = (code: string, evidence: string): Finding => ({ code, severity: 'warn', evidence });
const block = (code: string, evidence: string): Finding => ({ code, severity: 'block', evidence });

export interface SpecialistAgent {
  name: Exclude<AgentName, 'Recommendation'>;
  goal: string;
  run(input: OnboardingCase, prior: AgentResult[]): Promise<Finding[]>;
}

export interface RecommendationAgent {
  name: 'Recommendation';
  goal: string;
  run(input: OnboardingCase, prior: AgentResult[]): Promise<RecommendationOutput>;
}

/** Checks that required identity, address, and employment evidence is present. */
export const documentCompleteness: SpecialistAgent = {
  name: 'DocumentCompleteness',
  goal: 'Confirm required onboarding documents and fields are present',
  async run(c) {
    const findings: Finding[] = [];
    if (!c.idDocument) findings.push(warn('MISSING_ID', 'No identity document was supplied'));
    if (!c.addressProof) findings.push(warn('MISSING_ADDRESS_PROOF', 'No address proof was supplied'));
    if (!c.employer.trim()) findings.push(warn('MISSING_EMPLOYER', 'Employer or company name is empty'));
    if (!findings.length) findings.push(info('DOCUMENTS_COMPLETE', 'Identity, address, and employer fields are present'));
    return findings;
  },
};

/** Compares profile details with documents. Uses completeness findings to skip impossible checks. */
export const identityConsistency: SpecialistAgent = {
  name: 'IdentityConsistency',
  goal: 'Compare identity and address details across the profile and supporting documents',
  async run(c, prior) {
    const findings: Finding[] = [];
    const completeness = prior.find((r) => r.agent === 'DocumentCompleteness');
    const missing = new Set(
      (completeness?.findings ?? [])
        .filter((f) => f.code.startsWith('MISSING_'))
        .map((f) => f.code),
    );

    if (completeness?.status === 'failed') {
      findings.push(warn('COMPLETENESS_UNAVAILABLE', 'Document completeness output was unavailable, so identity checks ran with reduced context'));
    }

    if (!c.idDocument || missing.has('MISSING_ID')) {
      findings.push(warn('IDENTITY_CHECK_SKIPPED', 'Identity document is missing, so name and date-of-birth comparison could not run'));
    } else {
      if (!same(c.idDocument.name, c.profile.name)) {
        findings.push(warn('NAME_MISMATCH', `Profile name "${c.profile.name}" differs from ID name "${c.idDocument.name}"`));
      }
      if (c.idDocument.dob !== c.profile.dob) {
        findings.push(warn('DOB_MISMATCH', `Profile date of birth ${c.profile.dob} differs from ID date of birth ${c.idDocument.dob}`));
      }
      if (!same(c.idDocument.address, c.profile.address)) {
        findings.push(warn('ID_ADDRESS_MISMATCH', 'Address on the identity document differs from the customer profile'));
      }
    }

    if (!c.addressProof || missing.has('MISSING_ADDRESS_PROOF')) {
      findings.push(warn('ADDRESS_CHECK_SKIPPED', 'Address proof is missing, so the residential address could not be corroborated'));
    } else if (!same(c.addressProof.address, c.profile.address)) {
      findings.push(warn('ADDRESS_MISMATCH', 'Proof of address differs from the customer profile'));
    }

    if (!findings.length) {
      findings.push(info('IDENTITY_CONSISTENT', 'Profile, identity document, and address proof agree'));
    }
    return findings;
  },
};

/** Flags basic synthetic risk indicators. Independent of document findings. */
export const riskIndicator: SpecialistAgent = {
  name: 'RiskIndicator',
  goal: 'Identify basic sanctions, PEP, and high-risk country indicators',
  async run(c) {
    const findings: Finding[] = [];
    if (c.risk.sanctionsHit) findings.push(block('SANCTIONS_HIT', 'Synthetic sanctions screening returned a match'));
    if (c.risk.pep) findings.push(warn('PEP', 'Customer is marked as a politically exposed person'));
    if (c.risk.highRiskCountry) findings.push(warn('HIGH_RISK_COUNTRY', 'Customer has a high-risk country link'));
    if (!findings.length) findings.push(info('NO_RISK_INDICATORS', 'No PEP, sanctions, or high-risk country indicators were present'));
    return findings;
  },
};

/**
 * Consolidates specialist findings into a recommendation.
 * This agent recommends only; it never writes a decision or changes case status.
 */
export const recommendationAgent: RecommendationAgent = {
  name: 'Recommendation',
  goal: 'Produce an approve, reject, or refer recommendation from typed specialist findings',
  async run(_c, prior) {
    const findings = prior.flatMap((r) => r.findings.filter((f) => f.severity !== 'info'));
    const reasons = [
      ...prior.filter((r) => r.status === 'failed').map((r) => `${r.agent} failed after ${r.attempts} attempts: ${r.error}`),
      ...findings.map((f) => `${f.code}: ${f.evidence}`),
    ];

    if (prior.some((r) => r.status === 'failed')) {
      return {
        recommendation: 'REFER',
        reasons: reasons.length ? reasons : ['A specialist agent failed, so the case needs manual review'],
        findings,
      };
    }
    if (findings.some((f) => f.severity === 'block')) {
      return { recommendation: 'REJECT', reasons, findings };
    }
    if (findings.some((f) => f.severity === 'warn')) {
      return { recommendation: 'REFER', reasons, findings };
    }
    return {
      recommendation: 'APPROVE',
      reasons: ['All specialist checks passed with no blocking or warning findings'],
      findings: [],
    };
  },
};

export const specialists: SpecialistAgent[] = [
  documentCompleteness,
  identityConsistency,
  riskIndicator,
];
