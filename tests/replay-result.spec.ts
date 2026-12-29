import { test, expect } from '@playwright/test';
import { applyRecordingGaps, classifyReplay, type Expectation, type Proof, type RunnerReport } from '../src/lib/replay-result';

const proof: Proof = { completed: true, matches: true, observed: { status: 500, code: 'DISCOUNT_CHECKOUT_FAILURE' }, visible: true, expectedCode: 'DISCOUNT_CHECKOUT_FAILURE' };
const report = (status: string, errors: { message: string }[] = []): RunnerReport => ({ suites: [{ specs: [{ tests: [{ results: [{ status, errors }] }] }] }] });

test('only a passing actual test with matching evidence confirms reproduction', () => {
  expect(classifyReplay(report('passed'), 0, proof).status).toBe('confirmed');
  expect(classifyReplay(report('passed'), 0).status).toBe('error');
  expect(classifyReplay(report('passed'), 1, proof).status).toBe('error');
  expect(classifyReplay({ suites: [] }, 0, proof).status).toBe('error');
});

test('a completed healthy scenario is NOT REPRODUCED', () => {
  const healthy = { ...proof, matches: false, visible: false, observed: { status: 200, code: null } };
  expect(classifyReplay(report('failed', [{ message: 'BUGREEL_SIGNATURE_MISMATCH' }]), 1, healthy).status).toBe('not_reproduced');
});

test('selector, timeout, infrastructure, and teardown errors remain REPLAY ERROR', () => {
  for (const status of ['timedOut', 'interrupted', 'skipped']) expect(classifyReplay(report(status), 1, proof).status).toBe('error');
  expect(classifyReplay(report('failed', [{ message: 'locator.click timeout' }]), 1, { ...proof, matches: false }).status).toBe('error');
  expect(classifyReplay(report('failed', [{ message: 'BUGREEL_SIGNATURE_MISMATCH' }, { message: 'screenshot failed' }]), 1, { ...proof, matches: false }).status).toBe('error');
  expect(classifyReplay({ ...report('passed'), errors: ['worker crashed'] }, 0, proof).status).toBe('error');
});

test('local expectations classify without visible-error evidence', () => {
  const expectation: Expectation = { code: 'PAYMENT_DOWN', status: 503, requireVisible: false, method: 'POST', pathname: '/api/pay' };
  const localProof: Proof = { completed: true, matches: true, observed: { status: 503, code: 'PAYMENT_DOWN' }, visible: false, expectedCode: 'PAYMENT_DOWN' };
  expect(classifyReplay(report('passed'), 0, localProof, expectation).status).toBe('confirmed');
  const healthy = { ...localProof, matches: false, observed: { status: 200, code: 'HTTP_200' } };
  expect(classifyReplay(report('failed', [{ message: 'BUGREEL_SIGNATURE_MISMATCH' }]), 1, healthy, expectation).status).toBe('not_reproduced');
  expect(classifyReplay(report('passed'), 0, { ...localProof, expectedCode: 'DISCOUNT_CHECKOUT_FAILURE' }, expectation).status).toBe('error');
});

test('a recording with missed steps is never NOT REPRODUCED', () => {
  const step = (elapsedMs: number) => ({ id: String(elapsedMs), description: 'Click on "Save"', timestamp: '', elapsedMs });
  const failure = { code: 'X', message: '', method: 'POST', pathname: '/x', status: 500, networkId: 'n', visible: false };
  const networkErrors = [{ id: 'n', kind: 'http' as const, method: 'POST', url: 'http://127.0.0.1:1/x', status: 500, timestamp: '', elapsedMs: 1000, resourceType: 'fetch' }];
  const local = (missedSteps?: ReturnType<typeof step>[]) => ({ target: 'local' as const, failure, networkErrors, missedSteps });
  const absent = { status: 'not_reproduced' as const, message: 'absent' };
  expect(applyRecordingGaps(absent, local([step(500)]))).toMatchObject({ status: 'incomplete', message: expect.stringContaining('Click on "Save"') });
  expect(applyRecordingGaps(absent, local([]))).toEqual(absent);
  // An action after the recorded failure cannot have caused it.
  expect(applyRecordingGaps(absent, local([step(1500)]))).toEqual(absent);
  // Without a recorded failure there is no moment to compare with, so every missed step counts.
  expect(applyRecordingGaps(absent, { target: 'demo', networkErrors: [], missedSteps: [step(1500)] }).status).toBe('incomplete');
  // Recordings from earlier versions did not track missed steps.
  expect(applyRecordingGaps(absent, local()).status).toBe('incomplete');
  // An observed failure stays confirmed, and an error stays an error but names the likely cause.
  expect(applyRecordingGaps({ status: 'confirmed', message: 'seen' }, local([step(500)]))).toEqual({ status: 'confirmed', message: 'seen' });
  expect(applyRecordingGaps({ status: 'error', message: 'failed.' }, local([step(500)]))).toMatchObject({ status: 'error', message: expect.stringContaining('Click on "Save"') });
});
