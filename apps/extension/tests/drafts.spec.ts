import { activeState, expect, readDb, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Exported drafts must match the recorded failure and nothing else. The decoy page makes an unrelated origin
// fail with the same path, method, and status before any step, and (with ?only=decoy) instead of the real site.
// BugReel never runs drafts; these tests run them with the Playwright CLI only to prove the generator's semantics.

/** The bug is gone: the draft must fail on its own check after FAILURE_TIMEOUT, not run out its 30 s test clock. */
function expectFailedCheck({ exit, output, result }: Awaited<ReturnType<typeof runDraft>>) {
  expect(exit, output).toBe(1);
  expect(result!.status, output).toBe('failed');
  const failed = result!.steps.filter(step => step.error);
  expect(failed.map(step => step.title)).toEqual(['Check the recorded failure signature (passes while the bug is present)']);
  // At least 10 s: the draft's own timeout applies, not Playwright's 5 s default.
  expect(failed[0].duration).toBeGreaterThan(9_500);
  expect(result!.duration).toBeLessThan(20_000);
}

test('HTTP signature: only the recorded origin satisfies the draft, and a decoy origin alone makes it fail', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(150_000);
  await site.goto(server.url('/decoy.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByRole('button', { name: 'Checkout' }).click();
  await expect(site.locator('#result')).toHaveText('checkout done');
  await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network' && event.item.url === server.url('/api/fail')));
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: server.url('/api/fail') }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  expect(draft).toContain(`url.origin === "${server.origin}" && url.pathname === "/api/fail") responseStatuses.push(response.status());`);
  expect(draft.indexOf('const responseStatuses')).toBeGreaterThan(draft.indexOf('1. Open /decoy.html'));

  const real = await runDraft(testInfo.outputPath('real'), draft);
  expect(real.exit, real.output).toBe(0);
  // Same draft, but the page now only hits the other origin (same path, method, and status): it must fail.
  const decoyOnly = draft.replace(`page.goto("${server.url('/decoy.html')}")`, `page.goto("${server.url('/decoy.html?only=decoy')}")`);
  expect(decoyOnly).not.toBe(draft);
  const decoy = await runDraft(testInfo.outputPath('decoy'), decoyOnly);
  expect(decoy.exit).not.toBe(0);
  expect(decoy.output).toContain(`Expected POST ${server.origin}/api/fail to return HTTP 500, as recorded`);
});

test('HTTP signature: the draft passes while the endpoint fails and names the observed statuses once it returns 200 or is not called', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(150_000);
  await site.goto(server.url('/decoy.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByRole('button', { name: 'Checkout' }).click();
  await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network' && event.item.url === server.url('/api/fail')));
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: server.url('/api/fail') }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;

  const present = await runDraft(testInfo.outputPath('present'), draft);
  expect(present.exit, present.output).toBe(0);
  expect(present.result!.status).toBe('passed');
  for (const { only, received } of [{ only: 'fixed', received: '[200]' }, { only: 'nothing', received: '[]' }]) {
    const variant = draft.replace(`page.goto("${server.url('/decoy.html')}")`, `page.goto("${server.url(`/decoy.html?only=${only}`)}")`);
    expect(variant).not.toBe(draft);
    const run = await runDraft(testInfo.outputPath(only), variant);
    expectFailedCheck(run);
    expect(run.output).toContain(`Expected POST ${server.origin}/api/fail to return HTTP 500, as recorded`);
    expect(run.output).toContain('Expected value: 500');
    expect(run.output).toContain(`Received array: ${received}`);
  }
});

test('transport signature: only the recorded origin satisfies the draft, and a decoy origin alone makes it fail', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(150_000);
  await site.goto(server.url('/decoy.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByRole('button', { name: 'Break connection' }).click();
  await expect(site.locator('#result')).toHaveText('reset done');
  await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network' && event.item.kind === 'transport' && event.item.url === server.url('/api/reset')));
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: server.url('/api/reset') }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  expect(draft).toContain(`request.method === "GET" && url.origin === "${server.origin}" && url.pathname === "/api/reset"`);
  const real = await runDraft(testInfo.outputPath('real'), draft);
  expect(real.exit, real.output).toBe(0);
  const decoy = await runDraft(testInfo.outputPath('decoy'), draft.replace(`page.goto("${server.url('/decoy.html')}")`, `page.goto("${server.url('/decoy.html?only=decoy')}")`));
  expect(decoy.exit).not.toBe(0);
  expect(decoy.output).toContain(`Expected GET ${server.origin}/api/reset to fail, as recorded`);
});

test('uncaught exceptions (Error, TypeError, custom error, thrown string): each exported draft passes on the failing page and fails without it, with a different type, or with a longer message', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(400_000);
  await site.goto(server.url('/exceptions.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  const kinds = [
    { button: 'Throw Error', text: 'Error: Plain failure while rendering cart' },
    { button: 'Throw TypeError', text: "TypeError: Cannot read properties of null (reading 'cart')" },
    { button: 'Throw custom error', text: 'CheckoutError: Custom failure while rendering cart' },
    { button: 'Throw string', text: 'String thrown while rendering cart' },
  ];
  const observed: string[] = [];
  for (const kind of kinds) {
    const [error] = await Promise.all([site.waitForEvent('pageerror'), site.getByRole('button', { name: kind.button, exact: true }).click()]);
    observed.push(error.name ? `${error.name}: ${error.message}` : error.message);
  }
  // What the extension stores is what a draft rebuilds from Playwright's pageerror for the same throw.
  const events = await waitForEvents(panel, sessionId, list => list.filter(event => event.kind === 'console' && event.item.kind === 'exception').length === kinds.length);
  expect(events.filter(event => event.kind === 'console').map(event => event.item.message)).toEqual(kinds.map(kind => kind.text));
  expect(observed).toEqual(kinds.map(kind => kind.text));
  await stopRecording(panel);

  const startUrl = `page.goto("${server.url('/exceptions.html')}")`;
  for (const [index, kind] of kinds.entries()) {
    const item = panel.getByTestId('evidence-item').filter({ hasText: kind.text });
    await expect(item).toHaveCount(1);
    await item.getByTestId('signature').check();
    const draft = (await downloadText(panel, 'export-playwright')).text;
    expect(draft).toContain(`pageErrors.some(text => text === ${JSON.stringify(kind.text)} || text.startsWith(${JSON.stringify(`${kind.text}\n`)}))`);
    const real = await runDraft(testInfo.outputPath(`real-${index}`), draft);
    expect(real.exit, `${kind.button}: ${real.output}`).toBe(0);
    for (const mode of ['healthy', 'decoy', 'extended']) {
      const variant = draft.replace(startUrl, `page.goto("${server.url(`/exceptions.html?mode=${mode}`)}")`);
      expect(variant).not.toBe(draft);
      const run = await runDraft(testInfo.outputPath(`${mode}-${index}`), variant);
      expect(run.exit, `${kind.button} on ${mode}: ${run.output}`).not.toBe(0);
      expect(run.output).toContain('Expected the recorded uncaught exception');
      if (mode === 'healthy') expectFailedCheck(run);
    }
  }
});

test('console.assert: the captured message is what Playwright replays, and the draft listens for assert messages', async ({ panel, site }, testInfo) => {
  test.setTimeout(120_000);
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  const [message] = await Promise.all([site.waitForEvent('console', item => item.type() === 'assert'), site.getByRole('button', { name: 'Assert' }).click()]);
  const events = await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'console'));
  const captured = events.find(event => event.kind === 'console').item;
  expect(captured).toMatchObject({ kind: 'console', consoleType: 'assert' });
  // No assumed "Assertion failed:" prefix: the stored text equals what Playwright's ConsoleMessage.text() reports.
  expect(captured.message).toBe(message.text());
  expect(captured.message).toBe('Cart total must stay positive after discount');
  await stopRecording(panel);
  const item = panel.getByTestId('evidence-item').filter({ hasText: 'Console assertion failure' });
  await expect(item).toHaveCount(1);
  await item.getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  expect(draft).toContain('if (message.type() === "assert") consoleMessages.push(message.text());');
  expect(draft).toContain('text.includes("Cart total must stay positive after discount")');
  const run = await runDraft(testInfo.outputPath('assert'), draft);
  expect(run.exit, run.output).toBe(0);
  const json = JSON.parse((await downloadText(panel, 'export-json')).text);
  expect(json.evidence.console[0].consoleType).toBe('assert');
  expect((await readDb(panel)).events.filter(event => event.sessionId === sessionId && event.kind === 'console')).toHaveLength(1);
});
