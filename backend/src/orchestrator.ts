import { z } from 'zod';
import { recommendationAgent, specialists } from './agents.js';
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

async function runWithRetry<T>(
  name: AgentName,
  goal: string,
  c: OnboardingCase,
  execute: () => Promise<T>,
  parse: (value: unknown) => T,
): Promise<{ value?: T; result: AgentResult }> {
  const startedAt = new Date().toISOString();
  let error = '';
  for (let attempts = 1; attempts <= MAX_ATTEMPTS; attempts++) {
    try {
      if (c.simulateFailure === name) throw new Error('simulated failure');
      const value = parse(await withTimeout(execute()));
      return {
        value,
        result: {
          agent: name,
          goal,
          status: 'ok',
          findings: Array.isArray(value) ? value : (value as { findings: AgentResult['findings'] }).findings,
          attempts,
          startedAt,
          endedAt: new Date().toISOString(),
        },
      };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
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

function applyAutonomy(mode: AutonomyMode, recommendation: RunResult['recommendation'], results: AgentResult[]): Pick<RunResult, 'status' | 'policyNote'> {
  const allOk = results.every((r) => r.status === 'ok');
  if (mode === 'EXCEPTION_ONLY' && recommendation === 'APPROVE' && allOk) {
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

/**
 * Supervisor: run specialists in order, pass typed prior results forward,
 * then ask the recommendation agent for a non-executable outcome.
 */
export async function conduct(c: OnboardingCase, mode: AutonomyMode): Promise<RunResult> {
  const results: AgentResult[] = [];

  for (const agent of specialists) {
    const { result } = await runWithRetry(
      agent.name,
      agent.goal,
      c,
      () => agent.run(c, results),
      (value) => z.array(FindingSchema).parse(value),
    );
    results.push(result);
  }

  const recommendationRun = await runWithRetry(
    recommendationAgent.name,
    recommendationAgent.goal,
    c,
    () => recommendationAgent.run(c, results),
    (value) => RecommendationOutputSchema.parse(value),
  );
  results.push(recommendationRun.result);

  const output = recommendationRun.value ?? {
    recommendation: 'REFER' as const,
    reasons: [`Recommendation agent failed: ${recommendationRun.result.error}`],
    findings: [],
  };

  const gate = applyAutonomy(mode, output.recommendation, results);
  return {
    results,
    recommendation: output.recommendation,
    reasons: output.reasons,
    autonomyMode: mode,
    ...gate,
  };
}
