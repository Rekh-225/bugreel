import { test, expect } from '@playwright/test';
import { createAgentPacket } from '../src/lib/agent-packet';
import { prepareAgentPacket } from '../src/lib/server/agent-packet';
import type { Session } from '../src/lib/session';

const fixture = (): Session => ({
  id: '00000000-0000-0000-0000-000000000001', startedAt: '2026-09-19T10:00:00Z', startUrl: 'http://127.0.0.1:3000/demo-store', status: 'captured',
  events: [], actions: [{ id: '1', type: 'click', label: 'Click Checkout', timestamp: '', elapsedMs: 0 }],
  consoleErrors: [], networkErrors: [], screenshots: [], warnings: [],
  failure: { code: 'DISCOUNT_CHECKOUT_FAILURE', message: 'Failure', status: 500, pathname: '/api/demo/checkout', method: 'POST', networkId: '1', visible: true },
  generatedTest: { source: 'exact recorded test source', hash: 'source-hash', version: 1 },
  latestRun: { id: 'run', status: 'confirmed', startedAt: '', message: 'Confirmed', sourceHash: 'source-hash' },
});
const repository = { branch: 'main', commit: 'abc', dirty: false };

test('agent packet contains exact evidence, test, repo context, and demo protection', () => {
  const packet = createAgentPacket(fixture(), repository);
  expect(packet).toContain('https://github.com/Rekh-225/bugreel');
  expect(packet).toContain('exact recorded test source');
  expect(packet).toContain('DISCOUNT_CHECKOUT_FAILURE');
  expect(packet).toContain('Do not merge, deploy, or modify main');
  expect(packet).toContain('Screenshot image bytes are NOT included');
  expect(packet).toContain('test PASSES when the bug exists');
});

test('agent packet states the reproduction status and lists actions that were not recorded', () => {
  expect(createAgentPacket(fixture(), repository)).toContain('Automated reproduction: confirmed');
  expect(createAgentPacket(fixture(), repository)).not.toContain('NOT recorded');
  const incomplete = createAgentPacket({ ...fixture(), latestRun: undefined, missedSteps: [{ id: 'm', description: 'Click on "tile"', timestamp: '', elapsedMs: 0 }] }, repository);
  expect(incomplete).toContain('Automated reproduction: not run');
  expect(incomplete).toContain('## Actions that were NOT recorded');
  expect(incomplete).toContain('- Click on "tile"');
});

test('an agent packet needs a finished recording with a generated test', async () => {
  await expect(prepareAgentPacket({ ...fixture(), generatedTest: undefined })).rejects.toThrow('Finish a recording');
  await expect(prepareAgentPacket({ ...fixture(), status: 'recording' })).rejects.toThrow('Finish a recording');
  expect((await prepareAgentPacket(fixture())).packet).toContain('exact recorded test source');
});
