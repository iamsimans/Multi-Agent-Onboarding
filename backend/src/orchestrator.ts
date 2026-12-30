import { z } from 'zod';
import { agents, verdict } from './agents.js';
import { FindingSchema, type Agent, type AgentResult, type AutonomyMode, type OnboardingCase, type RunResult } from './types.js';

const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 5000;

async function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); });
  try { return await Promise.race([p, timeout]); } finally { clearTimeout(timer); }
}

async function runAgent(agent: Agent, c: OnboardingCase): Promise<AgentResult> {
  let error = '';
  for (let attempts = 1; attempts <= MAX_ATTEMPTS; attempts++) {
    try {
      if (c.simulateFailure === agent.name) throw new Error('simulated failure');
      const findings = z.array(FindingSchema).parse(await withTimeout(agent.run(c)));
      return { agent: agent.name, status: 'ok', findings, attempts };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { agent: agent.name, status: 'failed', findings: [], attempts: MAX_ATTEMPTS, error };
}

/** Conductor: fan out, collect, recommend, apply the autonomy gate. */
export async function conduct(c: OnboardingCase, mode: AutonomyMode): Promise<RunResult> {
  const results = await Promise.all(agents.map(a => runAgent(a, c)));
  const v = verdict(results);
  const auto = mode === 'EXCEPTION_ONLY' && v.recommendation === 'APPROVE';
  return { results, ...v, status: auto ? 'AUTO_APPROVED' : 'AWAITING_HUMAN' };
}
