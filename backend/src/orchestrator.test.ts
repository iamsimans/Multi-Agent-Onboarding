import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conduct } from './orchestrator.js';
import { CaseSchema, type OnboardingCase } from './types.js';

const cases: OnboardingCase[] = CaseSchema.array().parse(
  JSON.parse(readFileSync(new URL('../../data/cases.json', import.meta.url), 'utf8')),
);

test('clean case auto-approves only in exception mode', async () => {
  const exception = await conduct(cases[0], 'EXCEPTION_ONLY');
  const gated = await conduct(cases[0], 'APPROVAL_REQUIRED');
  assert.equal(exception.recommendation, 'APPROVE');
  assert.equal(exception.status, 'AUTO_APPROVED');
  assert.equal(gated.recommendation, 'APPROVE');
  assert.equal(gated.status, 'AWAITING_HUMAN');
});

test('identity agent receives completeness context and refers on mismatch', async () => {
  const run = await conduct(cases[2], 'EXCEPTION_ONLY');
  const identity = run.results.find((r) => r.agent === 'IdentityConsistency');
  assert.ok(identity?.findings.some((f) => f.code === 'DOB_MISMATCH'));
  assert.equal(run.recommendation, 'REFER');
  assert.equal(run.status, 'AWAITING_HUMAN');
});

test('sanctions hit is rejected and never auto-approved', async () => {
  const run = await conduct(cases[3], 'EXCEPTION_ONLY');
  assert.equal(run.recommendation, 'REJECT');
  assert.equal(run.status, 'AWAITING_HUMAN');
});

test('a failed agent can never produce APPROVE', async () => {
  const run = await conduct({ ...cases[0], simulateFailure: 'RiskIndicator' }, 'EXCEPTION_ONLY');
  assert.equal(run.recommendation, 'REFER');
  assert.equal(run.status, 'AWAITING_HUMAN');
  assert.equal(run.results.find((r) => r.agent === 'RiskIndicator')?.status, 'failed');
});

test('missing address proof is handed to the identity agent', async () => {
  const run = await conduct(cases[1], 'APPROVAL_REQUIRED');
  const identity = run.results.find((r) => r.agent === 'IdentityConsistency');
  assert.ok(identity?.findings.some((f) => f.code === 'ADDRESS_CHECK_SKIPPED'));
  assert.equal(run.recommendation, 'REFER');
});
