import type { Page } from '@playwright/test';
import { activeState, expect, interactions, readDb, serviceWorker, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Pages copy typed text into addresses. While typed text is not recorded, only addresses the user opened keep their
// query values and fragment; the names of the parameters and the path always stay.

const TYPED = "zebra o'hara"; // encodeURIComponent leaves the apostrophe unescaped
const LEAK = /zebra|hara/;
const navigations = (events: any[]) => interactions(events).filter(step => step.type === 'navigation').map(step => step.url.replace(/^https?:\/\/[^/]+/, '')); // eslint-disable-line @typescript-eslint/no-explicit-any

async function begin(panel: Page, recordValues = false) {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues });
  return (await activeState(panel))!.sessionId;
}

/** Stops, then returns everything BugReel kept or exports: stored records and the three text exports. */
async function finish(panel: Page) {
  await stopRecording(panel);
  for (const box of await panel.getByTestId('evidence-item').getByTestId('include-evidence').all()) await box.check();
  const failure = panel.getByTestId('evidence-item').filter({ hasText: 'HTTP 500' }).getByTestId('signature');
  if (await failure.count()) await failure.check();
  const [markdown, json, draft] = [await downloadText(panel, 'export-markdown'), await downloadText(panel, 'export-json'), await downloadText(panel, 'export-playwright')].map(file => file.text);
  return { stored: JSON.stringify(await readDb(panel)), markdown, json, draft };
}

test.beforeEach(async ({ site, server }) => { await site.goto(server.url('/address.html')); });

for (const recordValues of [false, true]) {
  const mode = `typed text ${recordValues ? 'on' : 'off'}`;

  test(`GET form, ${mode}`, async ({ panel, site }) => {
    const sessionId = await begin(panel, recordValues);
    await site.getByLabel('Patient').fill(TYPED);
    await site.getByRole('button', { name: 'Search' }).click();
    await site.waitForURL('**/results?*');
    await site.getByRole('button', { name: 'Export' }).click();
    const events = await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network'));
    expect(navigations(events)).toEqual(['/address.html', recordValues ? '/results?page=1&q=zebra+o%27hara' : '/results?page=REDACTED&q=REDACTED']);
    for (const text of Object.values(await finish(panel))) {
      expect(text).toMatch(/\/results\b/);
      if (recordValues) expect(text).toMatch(LEAK); else expect(text).not.toMatch(LEAK);
    }
  });

  test(`live search through replaceState, ${mode}`, async ({ panel, site }) => {
    const sessionId = await begin(panel, recordValues);
    await site.getByLabel('Filter').pressSequentially(TYPED);
    await site.waitForTimeout(800);
    const events = await waitForEvents(panel, sessionId, list => navigations(list).length > TYPED.length);
    expect(navigations(events).at(-1)).toBe(recordValues ? "/address.html?sort=name&filter=zebra%20o%27hara#zebra%20o'hara" : '/address.html?sort=REDACTED&filter=REDACTED#REDACTED');
    const kept = await finish(panel);
    for (const text of Object.values(kept)) if (recordValues) expect(text).toMatch(LEAK); else expect(text).not.toMatch(LEAK);
    expect(kept.json).toContain('/address.html?sort=');
  });

  test(`failing request, console message, and exception carrying the text, ${mode}`, async ({ panel, site }) => {
    const sessionId = await begin(panel, recordValues);
    await site.getByLabel('Lookup').fill(TYPED);
    await site.getByRole('button', { name: 'Find' }).click();
    const events = await waitForEvents(panel, sessionId, list => list.filter(event => event.kind === 'console').length >= 2 && list.some(event => event.kind === 'network'));
    const evidence = events.filter(event => event.item).map(event => event.item.message ?? event.item.url).join('\n');
    expect(evidence.match(recordValues ? /\/api\/fail\?limit=5&q=zebra/g : /\/api\/fail\?limit=REDACTED&q=REDACTED/g)).toHaveLength(3);
    for (const text of Object.values(await finish(panel))) {
      expect(text).toContain('/api/fail');
      if (recordValues) expect(text).toMatch(LEAK); else expect(text).not.toMatch(LEAK);
    }
  });
}

test('addresses the user opened keep their query: start page, address bar, and reload or Back to them; the page\'s own stay hidden on reload and Back', async ({ panel, site, server }) => {
  await site.goto(server.url('/address.html?view=compact#top'));
  const sessionId = await begin(panel);
  const seen = async (count: number) => navigations(await waitForEvents(panel, sessionId, list => navigations(list).length >= count)).slice(count - 1);
  expect(await seen(1)).toEqual(['/address.html?view=compact#top']);
  await site.reload();
  expect(await seen(2)).toEqual(['/address.html?view=compact#top']);
  await site.goto(server.url('/results?view=wide'));         // Playwright navigates like the address bar (transition "typed")
  expect(await seen(3)).toEqual(['/results?view=wide']);
  await site.goBack();
  expect(await seen(4)).toEqual(['/address.html?view=compact#top']);
  await site.getByLabel('Filter').fill('zebra');             // the page rewrites the address of an entry the user opened
  expect(await seen(5)).toEqual(['/address.html?sort=REDACTED&filter=REDACTED#REDACTED']);
  await site.reload();
  expect(await seen(6)).toEqual(['/address.html?sort=REDACTED&filter=REDACTED#REDACTED']);
  await site.getByRole('link', { name: 'Second page' }).click();
  expect(await seen(7)).toEqual(['/second.html']);
  await site.goBack();
  expect(await seen(8)).toEqual(['/address.html?sort=REDACTED&filter=REDACTED#REDACTED']);
  const kept = await finish(panel);
  for (const text of Object.values(kept)) expect(text).not.toMatch(LEAK);
  expect(kept.draft).toContain(`page.goto("${server.url('/address.html?view=compact#top')}")`);
});

for (const { failures, name, url, reload } of [
  { failures: 2, name: 'a reload is recognised when Chrome refuses the history at first', url: '/address.html?view=compact#top', reload: true },
  { failures: Infinity, name: 'an address is hidden when the history stays unavailable', url: '/address.html?view=REDACTED#REDACTED', reload: undefined },
]) test(name, async ({ context, panel, site, server }) => {
  await site.goto(server.url('/address.html?view=compact#top'));
  const sessionId = await begin(panel);
  await (await serviceWorker(context)).evaluate(count => {
    const original = chrome.debugger.sendCommand.bind(chrome.debugger) as (...args: unknown[]) => Promise<unknown>;
    let left = count ?? Number.POSITIVE_INFINITY; // Infinity arrives as null
    chrome.debugger.sendCommand = ((...args: unknown[]) => args[1] === 'Page.getNavigationHistory' && left-- > 0
      ? Promise.reject(new Error('{"code":-32000,"message":"Not attached to an active page"}')) : original(...args)) as typeof chrome.debugger.sendCommand;
  }, Number.isFinite(failures) ? failures : null);
  await site.reload();
  const steps = interactions(await waitForEvents(panel, sessionId, list => navigations(list).length >= 2)).filter(step => step.type === 'navigation');
  expect(navigations(await waitForEvents(panel, sessionId, () => true))).toEqual(['/address.html?view=compact#top', url]);
  expect(steps[1].reload).toBe(reload);
  await stopRecording(panel);
});

test('an address reached while paused is hidden when recording resumes there, and coordination state never holds it', async ({ panel, site }) => {
  const sessionId = await begin(panel);
  await panel.getByTestId('pause').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
  await site.getByLabel('Filter').fill('zebra');
  await expect.poll(() => panel.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))).toContain('filter=REDACTED');
  await panel.getByTestId('resume').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  expect(navigations(await waitForEvents(panel, sessionId, list => navigations(list).length >= 2))[1]).toBe('/address.html?sort=REDACTED&filter=REDACTED#REDACTED');
  expect(await panel.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))).not.toContain('zebra');
  await stopRecording(panel);
});

test('the draft of a GET-form session with hidden addresses still runs and finds the failure', async ({ panel, site }, testInfo) => {
  const sessionId = await begin(panel);
  await site.getByLabel('Patient').fill(TYPED);
  await site.getByRole('button', { name: 'Search' }).click();
  await site.waitForURL('**/results?*');
  await site.getByRole('button', { name: 'Export' }).click();
  await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network'));
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: 'HTTP 500' }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  expect(draft).not.toMatch(LEAK);
  expect(draft).toContain("page.on('response'");
  const { exit, output } = await runDraft(testInfo.outputPath('draft'), draft, { BUGREEL_VALUE_1: 'someone else' });
  expect(exit, output).toBe(0);
});
