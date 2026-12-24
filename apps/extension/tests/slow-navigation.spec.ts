import { activeState, expect, interactions, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// A page may answer long after the click that opened it. What counts is when the navigation started.

const navigations = (events: any[]) => interactions(events).filter(step => step.type === 'navigation'); // eslint-disable-line @typescript-eslint/no-explicit-any

test.beforeEach(async ({ site, panel, server }) => {
  await site.goto(server.url('/slow.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
});

test('a form whose answer takes 4 s: the draft clicks and waits for the address, and runs', async ({ panel, site }, testInfo) => {
  test.setTimeout(120_000);
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByLabel('Patient').fill('zebra');
  await site.getByRole('button', { name: 'Search' }).click();
  await site.waitForURL('**/slow-results?*');
  await site.getByRole('button', { name: 'Export' }).click();
  const events = await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network'));
  const [click, opened] = [interactions(events).find(step => step.type === 'click'), navigations(events)[1]];
  expect(opened).toMatchObject({ causedByAction: true, url: expect.stringContaining('/slow-results?q=REDACTED') });
  expect(opened.elapsedMs - click.elapsedMs).toBeGreaterThan(3500);
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: 'HTTP 500' }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  expect(draft).toMatch(/Click Search[\s\S]*Wait for navigation to \/slow-results[\s\S]*waitForURL/);
  expect(draft.match(/page\.goto\(.*/g)).toEqual([expect.stringContaining('/slow.html')]);
  const { exit, output } = await runDraft(testInfo.outputPath('draft'), draft, { BUGREEL_VALUE_1: 'someone else' });
  expect(exit, output).toBe(0);
});

test('a slow address-bar navigation right after a step is still the user\'s', async ({ panel, site, server }) => {
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByRole('button', { name: 'Do nothing' }).click();
  await site.goto(server.url('/slow-results?view=wide')); // Playwright navigates like the address bar (transition "typed")
  const events = await waitForEvents(panel, sessionId, list => navigations(list).length >= 2);
  expect(navigations(events)[1]).toMatchObject({ causedByAction: false, url: server.url('/slow-results?view=wide') });
  await stopRecording(panel);
  expect((await downloadText(panel, 'export-playwright')).text).toContain(`page.goto("${server.url('/slow-results?view=wide')}")`);
});

test('a navigation that starts 4 s after the last step is not attributed to it', async ({ panel, site }) => {
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByRole('button', { name: 'Leave later' }).click();
  await site.waitForURL('**/second.html');
  const events = await waitForEvents(panel, sessionId, list => navigations(list).length >= 2);
  expect(navigations(events)[1]).toMatchObject({ causedByAction: false });
  await stopRecording(panel);
});
