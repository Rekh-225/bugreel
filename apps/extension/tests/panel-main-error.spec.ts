import type { Page } from '@playwright/test';
import { assertionGap } from '../../../packages/core/src/index';
import { expect, readDb, sendToWorker, test } from './fixtures/extension';
import { downloadText, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// The "Is this the main error?" prompt: what it offers, what a press does, and what stays untouched until then.

const prompt = (panel: Page) => panel.getByTestId('main-error-prompt');
const radio = (panel: Page, name: string | RegExp) => panel.getByRole('radio', { name });

/** Records the fixture page while `during` uses it, then opens the review. `counts` is the part of the live counts to wait for. */
async function record(panel: Page, during: () => Promise<void>, counts: string) {
  await skipOnboarding(panel);
  await startRecording(panel);
  await during();
  await expect(panel.getByTestId('live-counts')).toContainText(counts);
  await stopRecording(panel);
}

async function reopen(panel: Page) {
  await panel.getByTestId('back').click();
  await panel.getByTestId('open-session').click();
  await expect(panel.getByTestId('title')).toBeVisible();
}

/** A console error first, then a failed checkout: HTTP 500 followed by another console error. */
const checkout = (panel: Page, site: Page) => record(panel, async () => {
  await site.getByRole('button', { name: 'Log problem' }).click();
  await site.getByTestId('checkout').click();
}, '2 console errors · 1 network errors');

test('the prompt offers the HTTP 500, not the console error that came first, and sets nothing by itself', async ({ panel, site }) => {
  await checkout(panel, site);
  await expect(prompt(panel)).toContainText('Is this the main error?');
  await expect(prompt(panel)).toContainText('POST /api/fail → HTTP 500');
  await expect(prompt(panel)).toContainText('Sets what the test draft checks for, and the title if it is empty.');
  await expect(panel.getByTestId('main-error-use')).toHaveAccessibleDescription(/POST \/api\/fail → HTTP 500/);
  await expect(panel.getByTestId('no-signature')).toBeChecked();
  await expect(panel.getByTestId('title')).toHaveValue('');
  await expect(panel.getByTestId('title-suggestion')).toHaveCount(0);
  const above = (await prompt(panel).boundingBox())!.y;
  expect(above).toBeLessThan((await panel.getByTestId('title').boundingBox())!.y);
  expect((await readDb(panel)).reviews).toEqual([]);
});

test('"Yes, use it" selects the item, fills an empty title, and moves focus to it', async ({ panel, site }) => {
  await checkout(panel, site);
  await panel.getByTestId('main-error-use').press('Enter');
  await expect(prompt(panel)).toHaveCount(0);
  await expect(radio(panel, 'Main error: POST → HTTP 500 Internal Server Error')).toBeChecked();
  await expect(panel.getByTestId('title')).toHaveValue('POST /api/fail returns HTTP 500');
  await expect(panel.getByTestId('title')).toBeFocused();
  expect((await downloadText(panel, 'export-playwright')).text).toContain('Check the recorded failure signature');
});

test('"Yes, use it" keeps a title that was already typed', async ({ panel, site }) => {
  await checkout(panel, site);
  await panel.getByTestId('title').fill('Checkout breaks');
  await panel.getByTestId('main-error-use').click();
  await expect(radio(panel, /^Main error: POST/)).toBeChecked();
  await expect(panel.getByTestId('title')).toHaveValue('Checkout breaks');
  await expect(panel.getByTestId('title')).toBeFocused();
});

test('"No" selects nothing, moves focus to the title, and the prompt stays away', async ({ panel, site }) => {
  await checkout(panel, site);
  await panel.getByTestId('main-error-dismiss').press('Enter');
  await expect(prompt(panel)).toHaveCount(0);
  await expect(panel.getByTestId('title')).toBeFocused();
  await expect(panel.getByTestId('title')).toHaveValue('');
  await expect(panel.getByTestId('no-signature')).toBeChecked();
  await reopen(panel);
  await expect(prompt(panel)).toHaveCount(0);
  await expect(panel.getByTestId('no-signature')).toBeChecked();
  expect((await readDb(panel)).reviews).toMatchObject([{ mainErrorDismissed: true, failureEvidenceId: null, title: '' }]);
  // The dismissal belongs to the panel: it is not part of the exported recording.
  expect((await downloadText(panel, 'export-json')).text).not.toContain('mainErrorDismissed');
});

test('the worker keeps the dismissal from a handed-over review and rejects a malformed one', async ({ panel, site }) => {
  await checkout(panel, site);
  await panel.getByTestId('title').fill('Stored title');
  await expect(panel.getByRole('region', { name: 'Review status' })).toContainText('Saved locally.');
  const [stored] = (await readDb(panel)).reviews;
  expect(stored).not.toHaveProperty('mainErrorDismissed');
  const later = (ms: number) => new Date(Date.parse(stored.updatedAt) + ms).toISOString();
  await expect(sendToWorker(panel, { type: 'saveReview', review: { ...stored, mainErrorDismissed: 'yes', updatedAt: later(1) } })).rejects.toThrow('Unsupported request.');
  await sendToWorker(panel, { type: 'saveReview', review: { ...stored, mainErrorDismissed: true, updatedAt: later(2) } });
  expect((await readDb(panel)).reviews).toMatchObject([{ mainErrorDismissed: true }]);
  await reopen(panel);
  await expect(prompt(panel)).toHaveCount(0);
});

test('choosing a main error in Evidence removes the prompt, and excluding the 500 withdraws the offer', async ({ panel, site }) => {
  await checkout(panel, site);
  const include = panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' }).getByTestId('include-evidence');
  await include.uncheck();
  await expect(prompt(panel)).toHaveCount(0);
  await include.check();
  await expect(prompt(panel)).toBeVisible();
  await radio(panel, 'Main error: Console error').first().check();
  await expect(prompt(panel)).toHaveCount(0);
});

test('an uncaught exception is offered when there is no 5xx', async ({ panel, site }) => {
  await record(panel, async () => {
    await site.getByRole('button', { name: 'Load missing' }).click();
    await site.getByRole('button', { name: 'Throw error' }).click();
  }, '1 console errors · 1 network errors');
  await expect(prompt(panel)).toContainText('Uncaught Error: Fixture exception while rendering cart');
  await panel.getByTestId('main-error-use').click();
  await expect(radio(panel, 'Main error: Uncaught exception')).toBeChecked();
  await expect(panel.getByTestId('title')).toHaveValue('Uncaught Error: Fixture exception while rendering cart');
});

for (const [what, button, counts] of [
  ['console errors', 'Log problem', '1 console errors · 0 network errors'],
  ['a 4xx response', 'Load missing', '0 console errors · 1 network errors'],
  ['a transport failure', 'Break connection', '0 console errors · 1 network errors'],
] as const) {
  test(`a session with only ${what} has no prompt`, async ({ panel, site }) => {
    await record(panel, () => site.getByRole('button', { name: button }).click(), counts);
    await expect(panel.getByTestId('evidence-item')).toHaveCount(1);
    await expect(prompt(panel)).toHaveCount(0);
  });
}

test('an exception the draft cannot assert on is not offered', async ({ panel, site }) => {
  await record(panel, async () => {
    await site.evaluate(() => {
      const button = document.createElement('button');
      button.textContent = 'Throw a tagged string';
      button.onclick = () => { setTimeout(() => { throw 'cart:total-mismatch-in-checkout'; }, 0); };
      document.querySelector('main')!.append(button);
    });
    await site.getByRole('button', { name: 'Throw a tagged string' }).click();
  }, '1 console errors');
  await expect(panel.getByTestId('evidence-item')).toContainText('cart:total-mismatch-in-checkout');
  await expect(prompt(panel)).toHaveCount(0);
});

test('redacted addresses and messages have no assertion, so the panel does not offer them', () => {
  const base = { id: 'x', elapsedMs: 0 };
  expect(assertionGap({ ...base, kind: 'http', method: 'GET', status: 500, url: 'http://127.0.0.1/orders/[REDACTED]' } as never)).toContain('no usable http(s) URL');
  expect(assertionGap({ ...base, kind: 'exception', message: '[REDACTED:email]' } as never)).toContain('too redacted');
  expect(assertionGap({ ...base, kind: 'http', method: 'GET', status: 500, url: 'http://127.0.0.1/orders' } as never)).toBeNull();
});

test('the radios form one named group around a list that keeps its list role', async ({ panel, site }) => {
  await checkout(panel, site);
  const group = panel.getByRole('radiogroup', { name: 'Main error' });
  await expect(group.getByRole('radio')).toHaveCount(4);
  await expect(group.getByRole('list')).toHaveCount(1);
  await expect(group.getByRole('list').getByRole('listitem')).toHaveCount(3);
  await expect(group.getByRole('radio', { name: 'No main error (visual or behavioural bug)' })).toBeChecked();
  await expect(panel.locator('#evidence')).toContainText('Untick items to leave them out of the export. You can mark one as the main error, and the Playwright draft will check that it occurs when it can. Exported files call this the failure signature.');
});

test('at 320 px Include sits on the title row and the pill stays on one line below it', async ({ panel, site }) => {
  await panel.setViewportSize({ width: 320, height: 700 });
  await checkout(panel, site);
  const item = panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' });
  const include = (await item.locator('.inline-check').boundingBox())!;
  const pill = (await item.locator('.pill-radio').boundingBox())!;
  expect(pill.height).toBeLessThan(30);
  expect(pill.y).toBeGreaterThan(include.y + include.height);
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

const CLEARED = 'Main error cleared because that item is no longer included.';
const http500 = (panel: Page) => panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' });

test('excluding the main error says that the mark was cleared, until it is included again or another is marked', async ({ panel, site }) => {
  await checkout(panel, site);
  const status = panel.getByTestId('main-error-cleared');
  // Each row's region is there before the text arrives, or the change would not be announced.
  await expect(panel.getByTestId('evidence-item').locator('[aria-live="polite"]')).toHaveText(['', '', '']);
  await expect(status).toHaveCount(0);
  await http500(panel).getByTestId('signature').check();
  await http500(panel).getByTestId('include-evidence').uncheck();
  await expect(status).toHaveText(CLEARED);
  await expect(status).toHaveAttribute('aria-live', 'polite');
  // It is said in the row that was just unticked.
  await expect(http500(panel).getByTestId('main-error-cleared')).toHaveText(CLEARED);
  await expect(panel.getByTestId('no-signature')).toBeChecked();
  await expect(panel.getByRole('status')).toHaveCount(0);
  await http500(panel).getByTestId('include-evidence').check();
  await expect(status).toHaveCount(0);
  await http500(panel).getByTestId('signature').check();
  await http500(panel).getByTestId('include-evidence').uncheck();
  for (const id of ['export-markdown', 'export-json', 'export-playwright']) expect((await downloadText(panel, id)).text).not.toContain(CLEARED);
  await radio(panel, 'Main error: Console error').first().check();
  await expect(status).toHaveCount(0);
});

test('the cleared status does not follow the reviewer out of the review', async ({ panel, site }) => {
  await checkout(panel, site);
  await http500(panel).getByTestId('signature').check();
  await http500(panel).getByTestId('include-evidence').uncheck();
  await expect(panel.getByTestId('main-error-cleared')).toHaveText(CLEARED);
  await reopen(panel);
  await expect(panel.getByTestId('main-error-cleared')).toHaveCount(0);
});

test('excluding an item that is not the main error says nothing', async ({ panel, site }) => {
  await checkout(panel, site);
  await http500(panel).getByTestId('include-evidence').uncheck();
  await expect(panel.getByTestId('main-error-cleared')).toHaveCount(0);
});

test('a mark cleared by exclusion is not an answer, so the prompt can offer the item again', async ({ panel, site }) => {
  await checkout(panel, site);
  await http500(panel).getByTestId('signature').check();
  await expect(prompt(panel)).toHaveCount(0);
  await http500(panel).getByTestId('include-evidence').uncheck();
  await http500(panel).getByTestId('include-evidence').check();
  await expect(prompt(panel)).toBeVisible();
});

for (const how of ['click', 'Space'] as const) {
  test(`choosing "No main error" by ${how}, although it is already selected, answers the prompt`, async ({ panel, site }) => {
    await checkout(panel, site);
    const none = panel.getByTestId('no-signature');
    await expect(none).toBeChecked();
    await expect(prompt(panel)).toBeVisible();
    if (how === 'click') await none.click(); else await none.press('Space');
    await expect(prompt(panel)).toHaveCount(0);
    await reopen(panel);
    await expect(prompt(panel)).toHaveCount(0);
  });
}

test('going back to "No main error" after marking an item does not bring the prompt back', async ({ panel, site }) => {
  await checkout(panel, site);
  await http500(panel).getByTestId('signature').check();
  await panel.getByTestId('no-signature').check();
  await expect(panel.getByTestId('no-signature')).toBeChecked();
  await expect(prompt(panel)).toHaveCount(0);
});

