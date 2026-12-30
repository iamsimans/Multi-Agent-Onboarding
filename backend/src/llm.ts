/**
 * Optional explanation writer.
 *
 * Rules still decide findings and the recommendation.
 * This file only asks Ollama or OpenAI to rewrite those findings in plainer English.
 * If the model is off, slow, or returns unsafe wording, the original rule text is kept.
 *
 * Local check:
 *   curl http://127.0.0.1:11434/api/tags
 */
import { z } from 'zod';
import type { AgentName, Finding, OnboardingCase, Recommendation } from './types.js';

const FindingRewrite = z.object({
  findings: z.array(z.object({
    code: z.string(),
    evidence: z.string().min(1),
  })),
  summary: z.string().min(1),
});

const RecommendationRewrite = z.object({
  reasons: z.array(z.string().min(1)).min(1),
  summary: z.string().min(1),
});

export interface LlmStatus {
  enabled: boolean;
  provider: 'ollama' | 'openai' | 'off';
  model: string;
}

function readProvider(): LlmStatus {
  const requested = (process.env.LLM_PROVIDER ?? 'off').toLowerCase();

  if (requested === 'off' || requested === 'mock') {
    return { enabled: false, provider: 'off', model: 'rules' };
  }

  if (requested === 'openai' && process.env.OPENAI_API_KEY) {
    return {
      enabled: true,
      provider: 'openai',
      model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    };
  }

  return {
    enabled: true,
    provider: 'ollama',
    model: process.env.OLLAMA_MODEL ?? 'llama3.2:3b',
  };
}

export function llmStatus(): LlmStatus {
  return readProvider();
}

async function completeJson(prompt: string): Promise<unknown> {
  const status = readProvider();
  if (!status.enabled) throw new Error('LLM disabled');

  const timeout = AbortSignal.timeout(20000);

  if (status.provider === 'openai') {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: timeout,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: status.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return only valid JSON. Do not invent facts.' },
          { role: 'user', content: prompt },
        ],
      }),
    });

    if (!response.ok) throw new Error(`OpenAI request failed (${response.status})`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return JSON.parse(body.choices?.[0]?.message?.content ?? '{}');
  }

  const response = await fetch(`${process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'}/api/chat`, {
    method: 'POST',
    signal: timeout,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: status.model,
      stream: false,
      format: 'json',
      messages: [
        { role: 'system', content: 'Return only valid JSON. Do not invent facts. Use only the supplied case data.' },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!response.ok) throw new Error(`Ollama request failed (${response.status})`);
  const body = await response.json() as { message?: { content?: string } };
  return JSON.parse(body.message?.content ?? '{}');
}

/** Rewrite one agent's findings. Returns null when the model is off or the reply is unusable. */
export async function explainFindings(
  agent: AgentName,
  goal: string,
  onboardingCase: OnboardingCase,
  findings: Finding[],
): Promise<{ findings: Finding[]; summary: string } | null> {
  if (!readProvider().enabled) return null;

  try {
    const parsed = FindingRewrite.parse(await completeJson(`
You are the ${agent} agent. Goal: ${goal}.
Rewrite the findings for a human reviewer in plain English.
Keep every original code. Do not add or remove findings. Do not change the decision.
Case: ${JSON.stringify(onboardingCase)}
Findings: ${JSON.stringify(findings)}
Return JSON: {"summary":"one or two sentences","findings":[{"code":"...","evidence":"..."}]}
`));

    const evidenceByCode = new Map(parsed.findings.map((item) => [item.code, item.evidence]));
    return {
      summary: parsed.summary,
      findings: findings.map((finding) => ({
        ...finding,
        evidence: evidenceByCode.get(finding.code) ?? finding.evidence,
      })),
    };
  } catch (error) {
    console.error('LLM finding rewrite failed', error);
    return null;
  }
}

/** Rewrite the final recommendation narrative. The recommendation value itself is not changed. */
export async function explainRecommendation(
  onboardingCase: OnboardingCase,
  recommendation: Recommendation,
  reasons: string[],
): Promise<{ reasons: string[]; summary: string } | null> {
  if (!readProvider().enabled) return null;

  try {
    const parsed = RecommendationRewrite.parse(await completeJson(`
You are the Recommendation agent for a synthetic bank onboarding review.
The rule engine already decided: ${recommendation}.
Meaning of the decision:
- APPROVE: checks passed; a human or policy may approve.
- REFER: send to a human reviewer. Do not say the customer failed, was rejected, or cannot proceed.
- REJECT: a blocking issue such as sanctions. A human still records the action.
Write a short reviewer explanation. Do not change the recommendation.
Case: ${JSON.stringify({
      id: onboardingCase.id,
      profile: onboardingCase.profile,
      employer: onboardingCase.employer,
      risk: onboardingCase.risk,
    })}
Rule reasons: ${JSON.stringify(reasons)}
Return JSON: {"summary":"two sentences for the reviewer","reasons":["plain English reason","..."]}
`));

    const text = `${parsed.summary} ${parsed.reasons.join(' ')}`.toLowerCase();
    if (recommendation === 'REFER' && /(reject|cannot proceed|failed the onboarding)/.test(text)) {
      return null;
    }
    if (recommendation === 'APPROVE' && /(reject|refer|missing|mismatch)/.test(text)) {
      return null;
    }

    return parsed;
  } catch (error) {
    console.error('LLM recommendation rewrite failed', error);
    return null;
  }
}
