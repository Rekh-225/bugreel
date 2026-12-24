import type { Page } from '@playwright/test';
import { activeState, expect, readDb, sendToWorker, stopServiceWorker, test } from './fixtures/extension';
import { downloadText, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

const PRIVACY = { name: 'Privacy & permissions' };
const bar = (panel: Page) => panel.getByRole('region', { name: 'Review status' });
const seconds = async (panel: Page) => {
  const [minutes, rest] = (await panel.getByLabel('Elapsed time').innerText()).split(':').map(Number);
  return minutes * 60 + rest;
};

async function openReview(panel: Page) {
  await skipOnboarding(panel);
  await startRecording(panel);
  await stopRecording(panel);
}

/** Types a title and holds the review's 300 ms save timer with a fake clock, so only an explicit flush can save it. */
async function typeUnsavedTitle(panel: Page, title: string) {
  await panel.clock.install();
  await panel.clock.pauseAt(Date.now() + 60_000);
  await panel.getByTestId('title').fill(title);
  await expect(bar(panel)).toContainText('Saving…');
  expect((await readDb(panel)).reviews).toEqual([]);
}

/** Makes every review write fail the way a full disk does, until the returned function is called. */
async function failReviewWrites(panel: Page) {
  await panel.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'reviews') throw new DOMException('Simulated storage limit', 'QuotaExceededError');
      return put.call(this, value, key);
    };
    Object.assign(window, { restorePut: () => { IDBObjectStore.prototype.put = put; } });
  });
  return () => panel.evaluate(() => (window as unknown as { restorePut: () => void }).restorePut());
}

test('an edit made just before leaving the review is saved', async ({ panel }) => {
  await openReview(panel);
  await typeUnsavedTitle(panel, 'Typed just before leaving');
  await panel.getByRole('button', PRIVACY).click();
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await expect.poll(async () => (await readDb(panel)).reviews.map(review => review.title)).toEqual(['Typed just before leaving']);
  await panel.getByTestId('onboarding-done').click();
  await expect(panel.getByTestId('title')).toHaveValue('Typed just before leaving');
});

for (const event of ['visibilitychange', 'pagehide'] as const) {
  test(`an unsaved edit is saved on ${event}, when the panel is hidden or closed`, async ({ panel }) => {
    await openReview(panel);
    await typeUnsavedTitle(panel, 'Typed just before closing');
    await panel.evaluate(type => {
      if (type === 'pagehide') { window.dispatchEvent(new Event(type)); return; }
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event(type));
    }, event);
    await expect(bar(panel)).toContainText('Saved locally.');
    expect((await readDb(panel)).reviews.map(review => review.title)).toEqual(['Typed just before closing']);
  });
}

for (const how of ['closed', 'reloaded'] as const) {
  test(`an edit made just before the panel is ${how} is saved`, async ({ context, extensionId, panel }) => {
    await openReview(panel);
    const other = await context.newPage();
    await other.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await typeUnsavedTitle(panel, 'Typed just before closing');
    if (how === 'closed') await panel.close(); else await panel.reload();
    await expect.poll(async () => (await readDb(other)).reviews.map(review => review.title)).toEqual(['Typed just before closing']);
  });
}

for (const how of ['closed', 'reloaded'] as const) {
  test(`with a sleeping worker, an edit the panel cannot write before it is ${how} is saved by the worker`, async ({ context, extensionId, panel }) => {
    await openReview(panel);
    const other = await context.newPage();
    await other.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await failReviewWrites(panel);
    const browser = await context.browser()!.newBrowserCDPSession();
    const workerRunning = async () => (await browser.send('Target.getTargets')).targetInfos.some(target => target.type === 'service_worker');
    expect(await workerRunning()).toBe(true);
    await stopServiceWorker(context, other);
    await expect.poll(workerRunning).toBe(false);
    await typeUnsavedTitle(panel, 'Saved by the worker');
    if (how === 'closed') await panel.close(); else await panel.reload();
    await expect.poll(async () => (await readDb(other)).reviews.map(review => review.title)).toEqual(['Saved by the worker']);
  });
}

test('the worker saves only well-formed reviews of existing sessions and never replaces a later edit', async ({ panel }) => {
  await openReview(panel);
  await panel.getByTestId('title').fill('Stored title');
  await expect(bar(panel)).toContainText('Saved locally.');
  const [stored] = (await readDb(panel)).reviews;
  const send = (review: unknown) => sendToWorker(panel, { type: 'saveReview', review });
  for (const bad of [null, { ...stored, sessionId: 'x' }, { ...stored, title: 5 }, { ...stored, notes: 'n'.repeat(5001) }, { ...stored, excludedActionIds: [1] }, { ...stored, updatedAt: 'later' }]) await expect(send(bad)).rejects.toThrow('Unsupported request.');
  await send({ ...stored, title: 'Late message', updatedAt: new Date(Date.parse(stored.updatedAt) - 1).toISOString() });
  expect((await readDb(panel)).reviews).toEqual([stored]);
  const updatedAt = new Date(Date.parse(stored.updatedAt) + 1).toISOString();
  await send({ ...stored, title: 'Later edit', updatedAt, extra: 'dropped' });
  expect((await readDb(panel)).reviews).toEqual([{ ...stored, title: 'Later edit', updatedAt }]);
  await sendToWorker(panel, { type: 'deleteSession', sessionId: stored.sessionId });
  expect(await send(stored)).toBe(false);
  expect((await readDb(panel)).reviews).toEqual([]);
});

test('the privacy view keeps the recording state, elapsed time, and live counts', async ({ panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await expect(panel.getByTestId('live-counts')).toContainText('1 steps');
  const counts = await panel.getByTestId('live-counts').elementHandle();
  await panel.getByRole('button', PRIVACY).click();
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  const before = await seconds(panel);
  await expect.poll(() => seconds(panel)).toBeGreaterThan(before);
  await site.getByRole('button', { name: 'Log problem' }).click();
  await expect(panel.getByTestId('live-counts')).toHaveText('2 steps · 1 console errors · 0 network errors · 0 not replayable');
  // The same element must survive the view change: a remounted live region is not announced.
  expect(await counts!.evaluate(node => node.isConnected)).toBe(true);
  await panel.getByRole('button', { name: 'Back to recording' }).click();
  await expect(panel.getByTestId('onboarding')).toHaveCount(0);
  expect(await counts!.evaluate(node => node.isConnected)).toBe(true);

  await panel.getByTestId('pause').click();
  await panel.getByRole('button', PRIVACY).click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
  await panel.getByTestId('onboarding-done').click();
  await expect(panel.getByTestId('resume')).toBeVisible();
  await stopRecording(panel);
  await panel.getByRole('button', PRIVACY).click();
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Back to recording' })).toHaveCount(0);
});

test('a failed review save is reported and does not block export', async ({ context, panel }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openReview(panel);
  const restore = await failReviewWrites(panel);
  await panel.getByTestId('title').fill('Kept in memory');
  const alert = bar(panel).getByRole('alert');
  await expect(alert).toHaveText('Not saved: Browser storage is full. Delete old BugReel sessions and try again.');
  expect((await downloadText(panel, 'export-markdown')).text).toContain('# Kept in memory');
  await panel.getByTestId('copy-markdown').click();
  await expect(panel.locator('.toast')).toHaveText('Report copied as Markdown');
  expect(await panel.evaluate(() => navigator.clipboard.readText())).toContain('# Kept in memory');
  await expect(alert).toBeVisible();

  await restore();
  await panel.getByTestId('expected').fill('Saving works again');
  await expect(bar(panel)).toContainText('Saved locally.');
  await expect(alert).toHaveCount(0);
  expect((await readDb(panel)).reviews).toMatchObject([{ title: 'Kept in memory', expected: 'Saving works again' }]);
});

test('Back stays once to show a save failure that was not on screen yet', async ({ panel }) => {
  await openReview(panel);
  await failReviewWrites(panel);
  await typeUnsavedTitle(panel, 'Fails on Back');
  await expect(bar(panel).getByRole('alert')).toHaveCount(0);
  await panel.getByTestId('back').click();
  await expect(bar(panel).getByRole('alert')).toContainText('Not saved: Browser storage is full.');
  await expect(panel.getByTestId('title')).toHaveValue('Fails on Back');
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('history-item')).toHaveCount(1);
});

test('Back leaves at once when the save failure is already on screen', async ({ panel }) => {
  await openReview(panel);
  await failReviewWrites(panel);
  await panel.getByTestId('title').fill('Cannot be saved');
  await expect(bar(panel).getByRole('alert')).toBeVisible();
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('history-item')).toHaveCount(1);
});

test('editing a session that was deleted elsewhere says so and still exports', async ({ context, extensionId, panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  const { sessionId } = (await activeState(panel))!;
  await stopRecording(panel);
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await sendToWorker(other, { type: 'deleteSession', sessionId });
  await panel.getByTestId('title').fill('Written after deletion');
  await expect(bar(panel).getByRole('alert')).toHaveText('Not saved: this session was deleted.');
  await expect(panel.getByText('Saved locally.')).toHaveCount(0);
  expect((await downloadText(panel, 'export-markdown')).text).toContain('# Written after deletion');
  await expect(bar(panel).getByRole('alert')).toBeVisible();
  expect(await readDb(other)).toMatchObject({ sessions: [], reviews: [] });
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('empty-history')).toBeVisible();
});

test('the live view, the review, and the history show the same number of steps', async ({ panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  // Clicking into a field and typing in two bursts are three stored interactions but one step.
  await site.getByLabel('Coupon code').click();
  await site.getByLabel('Coupon code').pressSequentially('SAVE');
  await site.waitForTimeout(1000);
  await site.getByLabel('Coupon code').pressSequentially('20');
  await site.getByRole('button', { name: 'Log problem' }).click();
  await expect(panel.getByTestId('live-steps').getByRole('listitem')).toHaveText([/Open/, /Enter/, /Click Log problem/]);
  expect((await readDb(panel)).sessions[0].counts.interactions).toBeGreaterThan(3);
  await expect(panel.getByTestId('live-counts')).toHaveText('3 steps · 1 console errors · 0 network errors · 0 not replayable');
  await expect(panel.locator('.stats li').first()).toHaveText('3Steps');
  await stopRecording(panel);
  await expect(panel.getByTestId('step')).toHaveCount(3);
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('history-item')).toContainText('3 steps · 1 error');
});

test('the elapsed time stops while paused and continues from there', async ({ panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await expect.poll(() => seconds(panel)).toBeGreaterThanOrEqual(1);
  await panel.getByTestId('pause').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
  await expect(panel.getByTestId('resume')).toBeEnabled();
  const frozen = await seconds(panel);
  await panel.waitForTimeout(4000);
  expect(await seconds(panel)).toBe(frozen);
  // A panel opened during the pause shows the same time.
  await panel.reload();
  await expect(panel.getByLabel('Elapsed time')).toHaveText(/\d/);
  expect(await seconds(panel)).toBe(frozen);
  await panel.getByTestId('resume').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  await expect.poll(() => seconds(panel), { intervals: [100] }).toBeGreaterThan(frozen);
  expect(await seconds(panel)).toBeLessThan(frozen + 3);
});

test('the screenshot preview is created once per captured screenshot', async ({ panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await panel.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    Object.assign(window, { created: 0 });
    URL.createObjectURL = value => { (window as unknown as { created: number }).created++; return create(value); };
  });
  const created = () => panel.evaluate(() => (window as unknown as { created: number }).created);
  const preview = panel.getByTestId('screenshot-preview');
  await panel.getByTestId('capture-screenshot').click();
  await expect(preview).toBeVisible();
  const first = await preview.getAttribute('src');
  await panel.waitForTimeout(3500);
  expect(await created()).toBe(1);
  await expect(preview).toHaveAttribute('src', first!);
  await panel.getByRole('button', { name: 'Replace screenshot' }).click();
  await expect(preview).not.toHaveAttribute('src', first!);
  expect(await created()).toBe(2);
  expect(await preview.evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth))).toBeGreaterThan(0);
});

test('the typed-text switch explains what is saved, left out, and hidden', async ({ panel }) => {
  await skipOnboarding(panel);
  await expect(panel.locator('.switch-row small')).toHaveText('Off by default. When on, text typed into ordinary fields is saved. Password fields are never recorded. The text in fields that look sensitive (email, phone, codes, payment, identifiers) is left out, based on how the page labels them. While this is off, values in page addresses are hidden too, except in addresses you open yourself.');
});
