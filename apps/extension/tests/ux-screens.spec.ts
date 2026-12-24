import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/extension';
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

test('panel states', async ({ panel, site }) => {
  test.setTimeout(120_000);
  await fs.mkdir(out, { recursive: true });
  await panel.setViewportSize({ width: 400, height: 860 });
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await shoot(panel, '1-onboarding');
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
