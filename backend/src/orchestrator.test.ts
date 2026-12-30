import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conduct } from './orchestrator.js';
import type { OnboardingCase } from './types.js';

const cases: OnboardingCase[] = JSON.parse(readFileSync(new URL('../../data/cases.json', import.meta.url), 'utf8'));

test('clean case auto-approves only in exception mode', async () => {
  assert.equal((await conduct(cases[0], 'EXCEPTION_ONLY')).status, 'AUTO_APPROVED');
  assert.equal((await conduct(cases[0], 'APPROVAL_REQUIRED')).status, 'AWAITING_HUMAN');
});
test('a failed agent can never produce APPROVE', async () => {
  const run = await conduct({ ...cases[0], simulateFailure: 'RiskRadar' }, 'EXCEPTION_ONLY');
  assert.equal(run.recommendation, 'REFER');
  assert.equal(run.status, 'AWAITING_HUMAN');
});
