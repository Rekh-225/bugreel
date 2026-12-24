import type { Page } from '@playwright/test';
import type { RecordedEvent } from '../../../packages/core/src/index';
import type { EventRecord } from '../src/shared/types';
import { interactionsOf } from '../src/sidepanel/data';
import { activeState, expect, interactions, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Typing is reported 600 ms after the last edit. A page that changes its address while the user types must still give a
// draft that types first and then waits for the address.

async function typeAndExport(panel: Page, site: Page, url: string, bursts: string[], recordValues: boolean) {
  await site.goto(url);
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues });
  const sessionId = (await activeState(panel))!.sessionId;
  await site.getByLabel('Find').focus();                     // no click: nothing else could have caused the change
  for (const text of bursts) {
    await site.keyboard.type(text, { delay: 120 });
    await site.waitForTimeout(900);
  }
  await site.getByRole('button', { name: 'Open' }).click();
  const events = await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network'));
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: 'HTTP 500' }).getByTestId('signature').check();
  const recording = JSON.parse((await downloadText(panel, 'export-json')).text);
  return { events, recording, labels: recording.actions.map((action: { label: string }) => action.label), draft: (await downloadText(panel, 'export-playwright')).text };
}

test('an address that changes with every edit: typing comes first, the wait names the final address, and the draft passes', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(90_000);
  const { events, recording, labels, draft } = await typeAndExport(panel, site, server.url('/live-search'), ['red'], true);
  // The address changes were stored first, one per key, and the typing step carries the time of the last edit.
  expect(interactions(events).map(step => step.type)).toEqual(['navigation', 'navigation', 'navigation', 'navigation', 'input', 'click']);
  const [, first, , last, typing] = interactions(events);
  expect(typing.elapsedMs).toBeGreaterThan(first.elapsedMs + 100);
  expect(typing.elapsedMs).toBeLessThanOrEqual(last.elapsedMs);
  expect(labels).toEqual(['Open /live-search', 'Enter "red" in Find', 'Wait for navigation to /live-search/find/red', 'Click Open']);
  expect(recording.actions.map((action: { elapsedMs: number }) => action.elapsedMs)).toEqual(recording.actions.map((action: { elapsedMs: number }) => action.elapsedMs).toSorted((a: number, b: number) => a - b));
  expect(draft.indexOf('.fill("red")')).toBeLessThan(draft.indexOf('page.waitForURL('));
  expect(draft.match(/page\.goto\(/g)).toHaveLength(1);
  const run = await runDraft(testInfo.outputPath('draft'), draft);
  expect(run.exit, run.output).toBe(0);
});

test('two pauses in typing give two typing steps, each followed by its own address, and the draft passes', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(90_000);
  const { labels, draft } = await typeAndExport(panel, site, server.url('/live-search'), ['re', 'd'], true);
  expect(labels).toEqual(['Open /live-search', 'Enter "re" in Find', 'Wait for navigation to /live-search/find/re', 'Enter "red" in Find', 'Wait for navigation to /live-search/find/red', 'Click Open']);
  const run = await runDraft(testInfo.outputPath('draft'), draft);
  expect(run.exit, run.output).toBe(0);
});

test('an address the page changes after its own delay, with typed text off: same order, and the draft passes', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(90_000);
  const { labels, draft } = await typeAndExport(panel, site, server.url('/live-search?mode=query'), ['red'], false);
  expect(labels).toEqual(['Open /live-search?mode=query', 'Enter [value not recorded] in Find', 'Wait for navigation to /live-search/results?q=REDACTED', 'Click Open']);
  expect(draft).not.toContain('red"');
  const run = await runDraft(testInfo.outputPath('draft'), draft, { BUGREEL_VALUE_1: 'blue' });
  expect(run.exit, run.output).toBe(0);
});

test('only navigations since the first edit move behind the typing step, and only in-page ones count as caused by it', () => {
  const record = (type: RecordedEvent['type'], elapsedMs: number, extra: Partial<RecordedEvent> = {}, editedFromMs?: number): EventRecord => ({
    sessionId: 's', id: `${type}-${elapsedMs}`, kind: 'interaction', ...(editedFromMs !== undefined ? { editedFromMs } : {}),
    event: { id: `${type}-${elapsedMs}`, sequence: 0, type, timestamp: new Date(elapsedMs).toISOString(), elapsedMs, url: 'https://shop.example/', causedByAction: false, ...extra },
  });
  const before = record('navigation', 100, { sameDocument: true }), during = record('navigation', 200, { sameDocument: true }), load = record('navigation', 310, { reload: true });
  const result = interactionsOf([before, during, load, record('input', 300, {}, 150), record('click', 400)]);
  expect(result.map(event => [event.id, event.elapsedMs, event.causedByAction])).toEqual([['navigation-100', 100, false], ['input-300', 300, false], ['navigation-200', 300, true], ['navigation-310', 310, false], ['click-400', 400, false]]);
  // Recordings made before typing carried its first edit keep the stored order.
  const old = [before, during, record('input', 300), record('click', 400)];
  expect(interactionsOf(old)).toEqual(old.map(item => (item as { event: RecordedEvent }).event));
});
