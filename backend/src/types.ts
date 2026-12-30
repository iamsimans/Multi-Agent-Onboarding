/**
 * Shared contracts for the API, agents, and UI.
 * Zod schemas validate incoming JSON. TypeScript types are inferred from those schemas.
 */
import { z } from 'zod';

const Person = z.object({
  name: z.string().min(1),
  dob: z.string().min(1),
  address: z.string().min(1),
});

export const AgentNameSchema = z.enum([
  'DocumentCompleteness',
  'IdentityConsistency',
  'RiskIndicator',
  'Recommendation',
]);
export type AgentName = z.infer<typeof AgentNameSchema>;

/** One synthetic onboarding case. simulateFailure is only for demoing retries. */
export const CaseSchema = z.object({
  id: z.string().min(1),
  profile: Person,
  idDocument: Person.nullable(),
  addressProof: z.object({ address: z.string().min(1) }).nullable(),
  employer: z.string(),
  risk: z.object({
    pep: z.boolean(),
    sanctionsHit: z.boolean(),
    highRiskCountry: z.boolean(),
  }),
  simulateFailure: AgentNameSchema.optional(),
});
export type OnboardingCase = z.infer<typeof CaseSchema>;

/** A single check result passed from one agent to the next. */
export const FindingSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(['info', 'warn', 'block']),
  evidence: z.string().min(1),
});
export type Finding = z.infer<typeof FindingSchema>;

/** What the supervisor stores after one agent finishes or fails. */
export const AgentResultSchema = z.object({
  agent: AgentNameSchema,
  goal: z.string(),
  status: z.enum(['ok', 'failed']),
  findings: z.array(FindingSchema),
  attempts: z.number().int().positive(),
  error: z.string().optional(),
  summary: z.string().optional(),
  startedAt: z.string(),
  endedAt: z.string(),
});
export type AgentResult = z.infer<typeof AgentResultSchema>;

export type Recommendation = 'APPROVE' | 'REJECT' | 'REFER';
export type AutonomyMode = 'APPROVAL_REQUIRED' | 'EXCEPTION_ONLY';
export type RunStatus = 'AWAITING_HUMAN' | 'AUTO_APPROVED' | 'DECIDED';

export const RecommendationOutputSchema = z.object({
  recommendation: z.enum(['APPROVE', 'REJECT', 'REFER']),
  reasons: z.array(z.string()),
  findings: z.array(FindingSchema),
});
export type RecommendationOutput = z.infer<typeof RecommendationOutputSchema>;

/** Final supervisor output saved on the run and shown in the UI. */
export interface RunResult {
  results: AgentResult[];
  recommendation: Recommendation;
  reasons: string[];
  status: Exclude<RunStatus, 'DECIDED'>;
  autonomyMode: AutonomyMode;
  policyNote: string;
  narrative?: string;
  llm?: { provider: string; model: string };
}
