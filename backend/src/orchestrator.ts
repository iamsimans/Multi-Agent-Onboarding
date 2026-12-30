/**
 * Supervisor for one review run.
 *
 * Order:
 *   1. Document Completeness
 *   2. Identity Consistency, using step 1 findings
 *   3. Risk Indicator
 *   4. Recommendation
 *   5. Autonomy gate
 *
 * The UI asks for a live stream, so this file can emit start / result / handoff events.
 */
import { z } from 'zod';
import { recommendationAgent, specialists } from './agents.js';
import { explainFindings, explainRecommendation, llmStatus } from './llm.js';
import {
  FindingSchema,
  RecommendationOutputSchema,
  type AgentName,
  type AgentResult,
  type AutonomyMode,
  type OnboardingCase,
  type RunResult,
} from './types.js';

const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 5000;

const AGENT_LABELS: Record<AgentName, string> = {
  DocumentCompleteness: 'Completeness',
  IdentityConsistency: 'Identity',
  RiskIndicator: 'Risk',
  Recommendation: 'Recommend',
};

export type ProgressEvent =
  | { type: 'start'; agent: AgentName }
  | { type: 'retry'; agent: AgentName; attempt: number }
  | { type: 'result'; result: AgentResult }
  | { type: 'handoff'; from: AgentName; to: AgentName | 'AutonomyGate'; summary: string };

export interface ConductOptions {
  onProgress?: (event: ProgressEvent) => void | Promise<void>;
  /** Extra pause so the UI can show one agent at a time. Tests leave this at 0. */
  paceMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
  });

  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Run one agent, validate its output, and retry up to MAX_ATTEMPTS. */
async function runWithRetry<T>(
  name: AgentName,
  goal: string,
  onboardingCase: OnboardingCase,
  execute: () => Promise<T>,
  parse: (value: unknown) => T,
  onProgress?: ConductOptions['onProgress'],
): Promise<{ value?: T; result: AgentResult }> {
  const startedAt = new Date().toISOString();
  let error = '';

  for (let attempts = 1; attempts <= MAX_ATTEMPTS; attempts++) {
    try {
      if (attempts > 1) {
        await onProgress?.({ type: 'retry', agent: name, attempt: attempts });
      }
      if (onboardingCase.simulateFailure === name) {
        throw new Error('simulated failure');
      }

      const value = parse(await withTimeout(execute()));
      const findings = Array.isArray(value)
        ? value
        : (value as { findings: AgentResult['findings'] }).findings;

      return {
        value,
        result: {
          agent: name,
          goal,
          status: 'ok',
          findings,
          attempts,
          startedAt,
          endedAt: new Date().toISOString(),
        },
      };
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
  }

  return {
    result: {
      agent: name,
      goal,
      status: 'failed',
      findings: [],
      attempts: MAX_ATTEMPTS,
      error,
      startedAt,
      endedAt: new Date().toISOString(),
    },
  };
}

/**
 * Agents recommend. This function decides whether a human must still act.
 * Exception-only mode can auto-record a clean approve. It still does not open an account.
 */
function applyAutonomy(
  mode: AutonomyMode,
  recommendation: RunResult['recommendation'],
  results: AgentResult[],
): Pick<RunResult, 'status' | 'policyNote'> {
  const allAgentsOk = results.every((result) => result.status === 'ok');

  if (mode === 'EXCEPTION_ONLY' && recommendation === 'APPROVE' && allAgentsOk) {
    return {
      status: 'AUTO_APPROVED',
      policyNote: 'Exception-only mode auto-approved a clean recommendation. Agents still did not execute an account-opening action.',
    };
  }

  if (mode === 'EXCEPTION_ONLY') {
    return {
      status: 'AWAITING_HUMAN',
      policyNote: 'Exception-only mode paused because the recommendation was not a clean approve, or an agent failed.',
    };
  }

  return {
    status: 'AWAITING_HUMAN',
    policyNote: 'Human approval is required before any onboarding action can be recorded.',
  };
}

export async function conduct(
  onboardingCase: OnboardingCase,
  mode: AutonomyMode,
  options: ConductOptions = {},
): Promise<RunResult> {
  const results: AgentResult[] = [];
  const paceMs = options.paceMs ?? 0;
  const emit = async (event: ProgressEvent) => {
    await options.onProgress?.(event);
  };

  for (const [index, agent] of specialists.entries()) {
    await emit({ type: 'start', agent: agent.name });
    if (paceMs) await sleep(paceMs);

    const { result } = await runWithRetry(
      agent.name,
      agent.goal,
      onboardingCase,
      () => agent.run(onboardingCase, results),
      (value) => z.array(FindingSchema).parse(value),
      emit,
    );

    // Optional wording rewrite. Codes and severity stay the same.
    if (result.status === 'ok') {
      const explained = await explainFindings(agent.name, agent.goal, onboardingCase, result.findings);
      if (explained) {
        result.findings = explained.findings;
        result.summary = explained.summary;
      }
    }

    results.push(result);
    await emit({ type: 'result', result });

    const nextAgent = specialists[index + 1]?.name ?? recommendationAgent.name;
    await emit({
      type: 'handoff',
      from: agent.name,
      to: nextAgent,
      summary: result.status === 'failed'
        ? `${AGENT_LABELS[agent.name]} failed. Passing the failure to ${AGENT_LABELS[nextAgent]}.`
        : `${AGENT_LABELS[agent.name]} finished. Passing findings to ${AGENT_LABELS[nextAgent]}.`,
    });
    if (paceMs) await sleep(paceMs);
  }

  await emit({ type: 'start', agent: recommendationAgent.name });
  if (paceMs) await sleep(paceMs);

  const recommendationRun = await runWithRetry(
    recommendationAgent.name,
    recommendationAgent.goal,
    onboardingCase,
    () => recommendationAgent.run(onboardingCase, results),
    (value) => RecommendationOutputSchema.parse(value),
    emit,
  );

  const output = recommendationRun.value ?? {
    recommendation: 'REFER' as const,
    reasons: [`Recommendation agent failed: ${recommendationRun.result.error}`],
    findings: [],
  };

  let narrative: string | undefined;
  if (recommendationRun.result.status === 'ok') {
    const explained = await explainRecommendation(onboardingCase, output.recommendation, output.reasons);
    const rewrittenEvidence = results.flatMap((result) =>
      result.findings
        .filter((finding) => finding.severity !== 'info')
        .map((finding) => finding.evidence),
    );

    if (rewrittenEvidence.length) {
      output.reasons = [
        ...results
          .filter((result) => result.status === 'failed')
          .map((result) => `${result.agent} failed after ${result.attempts} attempts: ${result.error}`),
        ...rewrittenEvidence,
      ];
    }

    if (explained) {
      narrative = explained.summary;
      recommendationRun.result.summary = explained.summary;
      recommendationRun.result.findings = output.findings;
    }
  }

  results.push(recommendationRun.result);
  await emit({ type: 'result', result: recommendationRun.result });

  const gate = applyAutonomy(mode, output.recommendation, results);
  await emit({
    type: 'handoff',
    from: recommendationAgent.name,
    to: 'AutonomyGate',
    summary: `Recommend finished with ${output.recommendation}. Passing it to the autonomy gate.`,
  });
  if (paceMs) await sleep(paceMs);

  const llm = llmStatus();
  return {
    results,
    recommendation: output.recommendation,
    reasons: output.reasons,
    autonomyMode: mode,
    narrative,
    llm: llm.enabled ? { provider: llm.provider, model: llm.model } : undefined,
    ...gate,
  };
}
