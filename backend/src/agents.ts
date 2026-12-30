/**
 * The four review agents.
 * Each agent has one job, typed input, and typed output.
 * Rules decide the findings. The LLM may later rewrite the wording.
 */
import type {
  AgentName,
  AgentResult,
  Finding,
  OnboardingCase,
  RecommendationOutput,
} from './types.js';

const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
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

/** Agent 1: confirm the file has the documents needed for review. */
export const documentCompleteness: SpecialistAgent = {
  name: 'DocumentCompleteness',
  goal: 'Confirm required onboarding documents and fields are present',
  async run(onboardingCase) {
    const findings: Finding[] = [];

    if (!onboardingCase.idDocument) {
      findings.push(warn('MISSING_ID', 'No identity document was supplied'));
    }
    if (!onboardingCase.addressProof) {
      findings.push(warn('MISSING_ADDRESS_PROOF', 'No address proof was supplied'));
    }
    if (!onboardingCase.employer.trim()) {
      findings.push(warn('MISSING_EMPLOYER', 'Employer or company name is empty'));
    }
    if (!findings.length) {
      findings.push(info('DOCUMENTS_COMPLETE', 'Identity, address, and employer fields are present'));
    }

    return findings;
  },
};

/**
 * Agent 2: compare profile details with the documents.
 * It reads Agent 1 findings so it can skip checks that cannot run.
 */
export const identityConsistency: SpecialistAgent = {
  name: 'IdentityConsistency',
  goal: 'Compare identity and address details across the profile and supporting documents',
  async run(onboardingCase, priorResults) {
    const findings: Finding[] = [];
    const completeness = priorResults.find((result) => result.agent === 'DocumentCompleteness');
    const missingCodes = new Set(
      (completeness?.findings ?? [])
        .filter((finding) => finding.code.startsWith('MISSING_'))
        .map((finding) => finding.code),
    );

    if (completeness?.status === 'failed') {
      findings.push(warn(
        'COMPLETENESS_UNAVAILABLE',
        'Document completeness output was unavailable, so identity checks ran with reduced context',
      ));
    }

    if (!onboardingCase.idDocument || missingCodes.has('MISSING_ID')) {
      findings.push(warn(
        'IDENTITY_CHECK_SKIPPED',
        'Identity document is missing, so name and date-of-birth comparison could not run',
      ));
    } else {
      if (!same(onboardingCase.idDocument.name, onboardingCase.profile.name)) {
        findings.push(warn(
          'NAME_MISMATCH',
          `Profile name "${onboardingCase.profile.name}" differs from ID name "${onboardingCase.idDocument.name}"`,
        ));
      }
      if (onboardingCase.idDocument.dob !== onboardingCase.profile.dob) {
        findings.push(warn(
          'DOB_MISMATCH',
          `Profile date of birth ${onboardingCase.profile.dob} differs from ID date of birth ${onboardingCase.idDocument.dob}`,
        ));
      }
      if (!same(onboardingCase.idDocument.address, onboardingCase.profile.address)) {
        findings.push(warn('ID_ADDRESS_MISMATCH', 'Address on the identity document differs from the customer profile'));
      }
    }

    if (!onboardingCase.addressProof || missingCodes.has('MISSING_ADDRESS_PROOF')) {
      findings.push(warn(
        'ADDRESS_CHECK_SKIPPED',
        'Address proof is missing, so the residential address could not be corroborated',
      ));
    } else if (!same(onboardingCase.addressProof.address, onboardingCase.profile.address)) {
      findings.push(warn('ADDRESS_MISMATCH', 'Proof of address differs from the customer profile'));
    }

    if (!findings.length) {
      findings.push(info('IDENTITY_CONSISTENT', 'Profile, identity document, and address proof agree'));
    }

    return findings;
  },
};

/** Agent 3: flag the synthetic risk indicators on the case. */
export const riskIndicator: SpecialistAgent = {
  name: 'RiskIndicator',
  goal: 'Identify basic sanctions, PEP, and high-risk country indicators',
  async run(onboardingCase) {
    const findings: Finding[] = [];

    if (onboardingCase.risk.sanctionsHit) {
      findings.push(block('SANCTIONS_HIT', 'Synthetic sanctions screening returned a match'));
    }
    if (onboardingCase.risk.pep) {
      findings.push(warn('PEP', 'Customer is marked as a politically exposed person'));
    }
    if (onboardingCase.risk.highRiskCountry) {
      findings.push(warn('HIGH_RISK_COUNTRY', 'Customer has a high-risk country link'));
    }
    if (!findings.length) {
      findings.push(info('NO_RISK_INDICATORS', 'No PEP, sanctions, or high-risk country indicators were present'));
    }

    return findings;
  },
};

/**
 * Agent 4: turn specialist findings into APPROVE, REJECT, or REFER.
 * This agent recommends only. It never writes a human decision.
 */
export const recommendationAgent: RecommendationAgent = {
  name: 'Recommendation',
  goal: 'Produce an approve, reject, or refer recommendation from typed specialist findings',
  async run(_onboardingCase, priorResults) {
    const findings = priorResults.flatMap((result) => result.findings.filter((finding) => finding.severity !== 'info'));
    const reasons = [
      ...priorResults
        .filter((result) => result.status === 'failed')
        .map((result) => `${result.agent} failed after ${result.attempts} attempts: ${result.error}`),
      ...findings.map((finding) => `${finding.code}: ${finding.evidence}`),
    ];

    if (priorResults.some((result) => result.status === 'failed')) {
      return {
        recommendation: 'REFER',
        reasons: reasons.length ? reasons : ['A specialist agent failed, so the case needs manual review'],
        findings,
      };
    }
    if (findings.some((finding) => finding.severity === 'block')) {
      return { recommendation: 'REJECT', reasons, findings };
    }
    if (findings.some((finding) => finding.severity === 'warn')) {
      return { recommendation: 'REFER', reasons, findings };
    }
    return {
      recommendation: 'APPROVE',
      reasons: ['All specialist checks passed with no blocking or warning findings'],
      findings: [],
    };
  },
};

/** Run order used by the supervisor. Recommendation runs after these three. */
export const specialists: SpecialistAgent[] = [
  documentCompleteness,
  identityConsistency,
  riskIndicator,
];
