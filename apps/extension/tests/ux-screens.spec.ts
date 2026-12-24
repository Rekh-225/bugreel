import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, stopServiceWorker, tabIdFor, test } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Design review captures of every panel state at real side-panel width, light and dark, into test-results/ux.
// Opt-in (BUGREEL_UX_SHOTS=1): screenshots are for people, not assertions.
test.skip(process.env.BUGREEL_UX_SHOTS !== '1', 'set BUGREEL_UX_SHOTS=1 to capture design review screenshots');

const out = path.resolve('test-results', 'ux');

async function shoot(panel: Page, name: string, fullPage = true) {
  for (const scheme of ['light', 'dark'] as const) {
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.waitForTimeout(300); // let colour transitions finish
    await panel.screenshot({ path: path.join(out, `${name}-${scheme}.png`), fullPage });
  }
  await panel.emulateMedia({ colorScheme: 'light' });
}

/** Shoots the panel-sized view with a section of the review at the top. */
async function shootSection(panel: Page, id: string, name: string) {
  await panel.evaluate(section => document.getElementById(section)!.scrollIntoView({ block: 'start' }), id);
  await shoot(panel, name, false);
}

test.beforeEach(async ({ panel }) => {
  await fs.mkdir(out, { recursive: true });
  await panel.setViewportSize({ width: 400, height: 860 });
});

test('panel states', async ({ panel, site }) => {
  test.setTimeout(120_000);
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await shoot(panel, '1-onboarding');
  await panel.getByTestId('onboarding-more').locator('summary').click();
  await shoot(panel, '1-onboarding-details');
  await skipOnboarding(panel);
  await shoot(panel, '2-home-empty');
  await startRecording(panel);
  await site.getByLabel('Full name').fill('Ada Example');
  await site.getByLabel('Coupon code').fill('SAVE20');
  await site.getByLabel('Password').pressSequentially('secret');
  await site.getByRole('button', { name: 'Log problem' }).click();
  await site.getByTestId('checkout').click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await panel.getByTestId('capture-screenshot').click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
  await shoot(panel, '3-recording', false);
  await panel.getByTestId('pause').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
  await shoot(panel, '4-paused', false);
  await panel.getByTestId('resume').click();
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' }).getByTestId('signature').check();
  await panel.evaluate(() => window.scrollTo(0, 0));
  await shoot(panel, '5-review-suggestion', false);
  await panel.getByTestId('title').fill('Checkout fails after applying a coupon');
  await shoot(panel, '5-review', false);
  for (const section of ['steps', 'evidence', 'export']) {
    await panel.evaluate(id => document.getElementById(id)!.scrollIntoView({ block: 'start' }), section);
    await shoot(panel, `5-review-${section}`, false);
  }
  await panel.getByText('Preview Playwright draft').click();
  await panel.getByTestId('export-markdown').click();
  await shoot(panel, '5-review-exported', false);
  await panel.getByTestId('back').click();
  await shoot(panel, '6-home-history');
  await panel.setViewportSize({ width: 320, height: 700 });
  await shoot(panel, '7-home-narrow');
});

test('main error prompt, excluded items, review at 320 px and the export section per screenshot state', async ({ panel, site }) => {
  test.setTimeout(120_000);
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByRole('button', { name: 'Log problem' }).click();
  await site.getByTestId('checkout').click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await panel.getByRole('button', { name: 'Privacy & permissions' }).click();
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await shoot(panel, '8-privacy-while-recording', false);
  await panel.getByRole('button', { name: 'Back to recording' }).click();
  await panel.getByTestId('capture-screenshot').click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
  await stopRecording(panel);
  await expect(panel.getByTestId('main-error-prompt')).toBeVisible();
  await shoot(panel, '9-main-error-prompt', false);
  await shootSection(panel, 'export', '10-export-screenshot-excluded');
  await panel.getByTestId('include-screenshot').check();
  await shootSection(panel, 'export', '10-export-screenshot-included');

  await panel.getByTestId('step').filter({ hasText: 'Click Log problem' }).getByRole('checkbox').uncheck();
  const failed = panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' });
  await failed.getByTestId('signature').check();
  await failed.getByTestId('include-evidence').uncheck();
  await shootSection(panel, 'evidence', '11-evidence-excluded');

  await panel.setViewportSize({ width: 320, height: 700 });
  await panel.evaluate(() => window.scrollTo(0, 0));
  await shoot(panel, '12-review-320-top', false);
  for (const section of ['steps', 'evidence', 'screenshot', 'export']) await shootSection(panel, section, `12-review-320-${section}`);
});

test('a session with no errors, no screenshot, and an armed delete', async ({ panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByRole('button', { name: 'Open settings view' }).click();
  await expect(panel.getByTestId('live-counts')).toContainText('3 steps');
  await stopRecording(panel);
  await expect(panel.getByTestId('no-evidence')).toBeVisible();
  await shoot(panel, '13-no-errors');
  await shootSection(panel, 'export', '10-export-screenshot-none');
  await panel.getByTestId('delete-session').click();
  await panel.getByTestId('delete-session-confirm').scrollIntoViewIfNeeded();
  await shoot(panel, '14-delete-armed-review', false);
  await panel.getByTestId('back').click();
  await panel.getByTestId('delete-session').click();
  await shoot(panel, '14-delete-armed-history');
});

test('an interrupted session and a page that cannot be recorded', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByTestId('checkout').click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await panel.evaluate(() => chrome.storage.session.clear());
  await stopServiceWorker(context, panel);
  await panel.reload();
  await expect(panel.getByTestId('interrupted-notice')).toBeVisible();
  await shoot(panel, '15-interrupted-home');
  await panel.getByTestId('open-interrupted').click();
  await expect(panel.getByTestId('interruption')).toBeVisible();
  await shoot(panel, '15-interrupted-review', false);
  await panel.getByTestId('back').click();

  await site.goto('chrome://version');
  await panel.goto(panel.url().replace(/tab=\d+/, `tab=${await tabIdFor(panel, 'chrome://version/')}`));
  await expect(panel.getByTestId('unsupported-reason')).toBeVisible();
  await shoot(panel, '16-no-recordable-tab');
});
