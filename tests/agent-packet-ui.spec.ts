import { test, expect } from '@playwright/test';
import { createAgentPacket } from '../src/lib/agent-packet';
import type { Session } from '../src/lib/session';

const id = '00000000-0000-0000-0000-000000000099';
const session: Session = {
  id, startedAt: '2026-09-19T10:00:00Z', stoppedAt: '2026-09-19T10:00:10Z', startUrl: 'http://127.0.0.1:3000/demo-store', status: 'captured',
  events: [], actions: [], networkErrors: [], consoleErrors: [], screenshots: [], warnings: [],
  failure: { code: 'DISCOUNT_CHECKOUT_FAILURE', message: 'Checkout failed', pathname: '/api/demo/checkout', method: 'POST', status: 500, networkId: '1', visible: true },
  generatedTest: { source: 'exact original test', hash: 'hash', version: 1 },
  latestRun: { id: 'run', status: 'confirmed', startedAt: '', message: 'Verified', sourceHash: 'hash' },
};
const repository = { branch: 'main', commit: 'test-commit', dirty: false };
const preview = { packet: createAgentPacket(session, repository), repository };

test('the agent packet can be copied and downloaded, and nothing is sent', async ({ page, context }) => {
  const sent: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET' || new URL(request.url()).origin !== 'http://127.0.0.1:3000' && !request.url().startsWith('blob:')) sent.push(`${request.method()} ${request.url()}`); });
  await page.route(`**/api/sessions/${id}`, route => route.fulfill({ json: session }));
  await page.route(`**/api/sessions/${id}/packet`, route => route.fulfill({ json: preview }));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`/sessions/${id}`);
  await page.getByTestId('copy-agent-packet').click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(preview.packet);
  const download = page.waitForEvent('download');
  await page.getByTestId('download-agent-packet').click();
  expect((await download).suggestedFilename()).toBe(`bugreel-${id}.md`);
  expect(sent).toEqual([]);
});

test('a packet that cannot be prepared shows the reason and keeps the buttons disabled', async ({ page }) => {
  await page.route(`**/api/sessions/${id}`, route => route.fulfill({ json: session }));
  await page.route(`**/api/sessions/${id}/packet`, route => route.fulfill({ status: 400, json: { error: 'Packet unavailable.' } }));
  await page.goto(`/sessions/${id}`);
  await expect(page.locator('#agent-packet').getByRole('alert')).toHaveText('Packet unavailable.');
  await expect(page.getByTestId('copy-agent-packet')).toBeDisabled();
  await expect(page.getByTestId('download-agent-packet')).toBeDisabled();
});
