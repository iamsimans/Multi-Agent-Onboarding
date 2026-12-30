import { z } from 'zod';

const Person = z.object({ name: z.string(), dob: z.string(), address: z.string() });
export const CaseSchema = z.object({
  id: z.string().min(1),
  profile: Person,
  idDocument: Person.nullable(),
  addressProof: z.object({ address: z.string() }).nullable(),
  employer: z.string(),
  risk: z.object({ pep: z.boolean(), sanctionsHit: z.boolean(), highRiskCountry: z.boolean() }),
  simulateFailure: z.enum(['DocHawk', 'TwinCheck', 'RiskRadar']).optional(),
});
export type OnboardingCase = z.infer<typeof CaseSchema>;

export const FindingSchema = z.object({
  code: z.string(),
  severity: z.enum(['warn', 'block']),
  evidence: z.string(),
});
export type Finding = z.infer<typeof FindingSchema>;

export interface AgentResult {
  agent: string;
  status: 'ok' | 'failed';
  findings: Finding[];
  attempts: number;
  error?: string;
}
export interface Agent {
  name: 'DocHawk' | 'TwinCheck' | 'RiskRadar';
  goal: string;
  run(c: OnboardingCase): Promise<Finding[]>;
}
export type Recommendation = 'APPROVE' | 'REJECT' | 'REFER';
export type AutonomyMode = 'APPROVAL_REQUIRED' | 'EXCEPTION_ONLY';
export interface RunResult {
  results: AgentResult[];
  recommendation: Recommendation;
  reasons: string[];
  status: 'AWAITING_HUMAN' | 'AUTO_APPROVED';
}
