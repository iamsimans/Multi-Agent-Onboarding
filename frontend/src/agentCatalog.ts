/**
 * Short labels for the UI. The real agent logic lives in backend/src/agents.ts.
 */
import type { AgentName } from '../../backend/src/types';

export interface AgentGuide {
  name: AgentName;
  step: number;
  title: string;
  blurb: string;
}

export const AGENTS: AgentGuide[] = [
  { name: 'DocumentCompleteness', step: 1, title: 'Completeness', blurb: 'Checks ID, address proof, and employer.' },
  { name: 'IdentityConsistency', step: 2, title: 'Identity', blurb: 'Compares name, date of birth, and address.' },
  { name: 'RiskIndicator', step: 3, title: 'Risk', blurb: 'Flags sanctions, PEP, and high-risk country.' },
  { name: 'Recommendation', step: 4, title: 'Recommend', blurb: 'Turns findings into Approve, Reject, or Refer.' },
];

/** One-line hint shown next to each sample case. */
export const CASE_GUIDE: Record<string, string> = {
  'C-001': 'Clean',
  'C-002': 'Missing address',
  'C-003': 'DOB mismatch',
  'C-004': 'Sanctions',
  'C-005': 'Agent failure',
  'C-006': 'PEP / country',
};
