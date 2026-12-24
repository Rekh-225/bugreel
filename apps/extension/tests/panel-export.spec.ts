import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// The Export section and the review bar: what each row says, and where the jump buttons take the keyboard.

const SENTENCE = 'BugReel does not run exported tests and does not confirm that the bug reproduces.';
const bar = (panel: Page) => panel.getByRole('region', { name: 'Review status' });
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function record(panel: Page, during?: () => Promise<void>) {
  await skipOnboarding(panel);
  await startRecording(panel);
  await during?.();
  await stopRecording(panel);
}

async function capture(panel: Page) {
  await panel.getByTestId('capture-screenshot').click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
}

test('Go to export scrolls to the section and moves focus to its heading', async ({ panel }) => {
  await panel.setViewportSize({ width: 400, height: 600 });
  await record(panel);
  const heading = panel.getByRole('heading', { name: 'Export' });
  await expect(heading).not.toBeInViewport();
  await panel.getByRole('button', { name: 'Go to export' }).press('Enter');
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await panel.keyboard.press('Tab');
  await expect(panel.getByTestId('copy-markdown')).toBeFocused();
  await expect(panel.getByTestId('copy-markdown')).toBeInViewport();
});

test('a complete draft says it is unverified beside its buttons, with the notes closed', async ({ panel, site }) => {
  // A recording without any interaction would be incomplete.
  await record(panel, async () => {
    await site.getByRole('button', { name: 'Log problem' }).click();
    await expect(panel.getByTestId('live-counts')).toContainText('2 steps');
  });
  const status = panel.getByTestId('draft-status');
  await expect(status).toBeVisible();
  await expect(status).toHaveText(`Playwright draft: unverified draft. ${SENTENCE}`);
  await expect(panel.getByTestId('draft-notes')).not.toHaveAttribute('open');
  await expect(panel.getByTestId('draft-notes').getByRole('listitem').first()).toBeHidden();
  await expect(panel.getByTestId('draft-first-note')).toHaveCount(0);
  for (const id of ['copy-playwright', 'export-playwright']) await expect(panel.getByTestId(id)).toHaveAccessibleDescription(`Playwright draft: unverified draft. ${SENTENCE}`);
  // Read in order: the row title, the sentence, then the buttons.
  const title = await box(panel.getByRole('heading', { name: 'Playwright draft' }));
  expect((await box(status)).y).toBeGreaterThan(title.y);
  expect((await box(panel.getByTestId('copy-playwright'))).y).toBeGreaterThan((await box(status)).y);
});

test('an incomplete draft keeps the reason in view while the notes stay closed', async ({ panel }) => {
  await record(panel, async () => {
    await panel.getByTestId('pause').click();
    await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
    await panel.getByTestId('resume').click();
    await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  });
  await expect(panel.getByTestId('draft-status')).toBeVisible();
  await expect(panel.getByTestId('draft-status')).toHaveText(`Playwright draft: incomplete, unverified draft. ${SENTENCE}`);
  await expect(panel.getByTestId('draft-first-note')).toBeVisible();
  await expect(panel.getByTestId('draft-first-note')).toContainText('Recording was paused once.');
  await expect(panel.getByTestId('draft-notes')).not.toHaveAttribute('open');
  for (const id of ['copy-playwright', 'export-playwright']) await expect(panel.getByTestId(id)).toHaveAccessibleDescription(`Playwright draft: incomplete, unverified draft. ${SENTENCE}`);
});

test('a session without a screenshot says so in the summary, the chips, and the screenshot row', async ({ panel }) => {
  await record(panel);
  await expect(panel.getByTestId('export-summary')).toHaveText('This report includes 1 of 1 step and no errors. Screenshot not included.');
  await expect(panel.getByTestId('screenshot-chip')).toHaveText('No screenshot');
  await expect(panel.getByTestId('screenshot-state')).toHaveText('No screenshot in this session.');
  await expect(panel.getByTestId('export-screenshot')).toBeDisabled();
  await expect(panel.getByTestId('go-to-screenshot')).toHaveCount(0);
});

for (const height of [860, 420]) {
  test(`a captured screenshot can be reached from the export row and included (${height} px high)`, async ({ panel }) => {
    await panel.setViewportSize({ width: 400, height });
    await record(panel, () => capture(panel));
    const chip = panel.getByTestId('screenshot-chip');
    const state = panel.getByTestId('screenshot-state');
    await expect(chip).toHaveText('Screenshot not included');
    await expect(state).toHaveText('Captured, but not included.');
    await expect(panel.getByTestId('export-screenshot')).toBeDisabled();
    await expect(panel.getByTestId('export-summary')).toContainText('Screenshot not included.');

    await panel.getByTestId('go-to-screenshot').press('Enter');
    const include = panel.getByTestId('include-screenshot');
    await expect(include).toBeFocused();
    await expect(include).toBeInViewport({ ratio: 1 });
    // Not under the sticky bar either.
    await expect.poll(async () => (await box(bar(panel))).y - ((await box(include)).y + (await box(include)).height)).toBeGreaterThanOrEqual(0);

    await panel.keyboard.press('Space');
    await expect(chip).toHaveText('Screenshot');
    await expect(state).toHaveText('PNG, as captured.');
    await expect(panel.getByTestId('export-summary')).toContainText('Screenshot included.');
    await expect(panel.getByTestId('export-screenshot')).toBeEnabled();
    await expect(panel.getByTestId('go-to-screenshot')).toHaveCount(0);
  });
}

test('at 320 px a long save error leaves Go to export on screen and the toast above the bar', async ({ context, panel }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await panel.setViewportSize({ width: 320, height: 640 });
  await record(panel);
  await panel.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'reviews') throw new DOMException('Simulated storage limit', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  await panel.getByTestId('title').fill('Cannot be saved');
  await expect(bar(panel).getByRole('alert')).toHaveText('Not saved: Browser storage is full. Delete old BugReel sessions and try again.');
  const go = await box(panel.getByTestId('go-to-export'));
  expect(go.x + go.width).toBeLessThanOrEqual(320);
  expect(go.y + go.height).toBeLessThanOrEqual(640);
  expect(go.height).toBeLessThan(40); // the label did not wrap
  await expect(panel.getByTestId('go-to-export')).toBeInViewport({ ratio: 1 });

  await panel.getByTestId('copy-markdown').click();
  const toast = panel.locator('.toast');
  await expect(toast).toHaveText('Report copied as Markdown');
  await expect.poll(async () => (await box(bar(panel))).y - ((await box(toast)).y + (await box(toast)).height)).toBeGreaterThanOrEqual(0);
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a failed copy or download says so in the row whose button failed', async ({ panel }) => {
  await record(panel);
  await panel.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
    document.execCommand = () => false;
    URL.createObjectURL = () => { throw new Error('Simulated download failure'); };
  });
  const row = (name: string) => panel.locator('.export-row').filter({ has: panel.getByRole('heading', { name }) });
  await panel.getByTestId('copy-markdown').click();
  await expect(row('Markdown report').getByRole('alert')).toHaveText('Copying is not available here. Download the report instead.');
  await expect(panel.getByTestId('error')).toHaveCount(1);
  for (const [button, name] of [['export-playwright', 'Playwright draft'], ['export-json', 'JSON recording'], ['export-markdown', 'Markdown report']]) {
    await panel.getByTestId(button).click();
    await expect(row(name).getByRole('alert')).toHaveText('Simulated download failure');
    await expect(panel.getByTestId('error')).toHaveCount(1);
  }
});

