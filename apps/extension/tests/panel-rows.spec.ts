import type { Page } from '@playwright/test';
import { expect, readDb, serviceWorker, stopServiceWorker, tabIdFor, test } from './fixtures/extension';
import { downloadText, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Step, evidence and history rows, the recording hints, spoken announcements, where focus goes when the view changes,
// export file names, and the notices for an interrupted recording and a page Chrome does not allow.

async function record(panel: Page, during: () => Promise<void>, counts: string) {
  await skipOnboarding(panel);
  await startRecording(panel);
  await during();
  await expect(panel.getByTestId('live-counts')).toContainText(counts);
  await stopRecording(panel);
}

const checkout = (panel: Page, site: Page) => record(panel, async () => {
  await site.getByRole('button', { name: 'Log problem' }).click();
  await site.getByTestId('checkout').click();
}, '1 network errors');

const overflow = (panel: Page) => panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('a step row is a number, one checkbox and the offset; a left-out step says so and stays readable', async ({ panel, site }) => {
  await checkout(panel, site);
  const step = panel.getByTestId('step').filter({ hasText: 'Click Log problem' });
  await expect(step.getByRole('checkbox')).toHaveCount(1);
  await expect(step.locator('.step-num')).toHaveText('2');
  await expect(step.locator('.step-no, svg')).toHaveCount(0);
  await expect(step.locator('.step-time')).toHaveText(/^\+\d+:\d\d$/);
  await expect(step).not.toContainText('Not included');
  await step.getByRole('checkbox').uncheck();
  await expect(step).toContainText('Not included');
  await expect(step.locator('.step-text')).toHaveCSS('text-decoration-line', 'none');
  await expect(step).toHaveCSS('border-top-style', 'dashed');
  const ink = await panel.locator('body').evaluate(body => getComputedStyle(body).color);
  await expect(step.locator('.step-text')).toHaveCSS('color', ink);
});

test('Include is on the title row of an evidence item, keeps its word and is at least 24 px high', async ({ panel, site }) => {
  await panel.setViewportSize({ width: 320, height: 700 });
  await checkout(panel, site);
  for (const item of await panel.getByTestId('evidence-item').all()) {
    const include = item.locator('.evidence-head .inline-check');
    await expect(include).toHaveText('Include');
    const box = (await include.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(24);
    const label = (await item.locator('.evidence-label').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(label.x + label.width);
    expect(box.y).toBeLessThan(label.y + label.height);
  }
  expect(await overflow(panel)).toBeLessThanOrEqual(0);
});

test('a history row is named by what it shows: the title, or the host when there is none', async ({ panel, site, server }) => {
  const host = new URL(server.url('/')).host;
  await checkout(panel, site);
  await panel.getByTestId('title').fill('Coupon breaks checkout');
  await panel.getByTestId('back').click();
  await startRecording(panel);
  await stopRecording(panel);
  await panel.getByTestId('back').click();
  const [untitled, titled] = [panel.getByTestId('history-item').nth(0), panel.getByTestId('history-item').nth(1)];
  await expect(untitled.locator('.history-title')).toHaveText(host);
  await expect(untitled.locator('.history-meta')).not.toContainText(host);
  await expect(titled.locator('.history-title')).toHaveText('Coupon breaks checkout');
  await expect(titled.locator('.history-meta')).toContainText(`${host} · Today, `);
  await expect(titled.locator('.history-meta')).toContainText('· 3 steps · 3 errors');
  await expect(titled.getByTestId('status-badge')).toHaveText('Completed');
  for (const row of [untitled, titled]) await expect(row.getByTestId('open-session')).not.toHaveAttribute('aria-label', /./);
  await expect(titled.getByTestId('open-session')).toHaveAccessibleName(/Coupon breaks checkout.*3 steps.*Completed/);
  await expect(titled.getByTestId('delete-session')).toHaveAccessibleName(/^Delete “Coupon breaks checkout” from Today/);
  await expect(untitled.getByTestId('delete-session')).toHaveAccessibleName(new RegExp(`^Delete the ${host} session from`));
});

test('the recording screen says how to finish and offers the screenshot in time', async ({ panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await expect(panel.getByText('Reproduce the bug in the tab, then press Stop and review.', { exact: true })).toBeVisible();
  await expect(panel.getByText('Take a screenshot before you stop. You cannot add one afterwards.', { exact: true })).toBeVisible();
  await expect(panel.getByTestId('capture-screenshot')).toHaveAccessibleDescription('Take a screenshot before you stop. You cannot add one afterwards.');
  await expect(panel.locator('.stats li span')).toHaveText(['Steps', 'Console', 'Network']);
  await site.getByLabel('Full name').press('Escape');
  await expect(panel.locator('.stats li span')).toHaveText(['Steps', 'Console', 'Network', 'Not replayable']);
  await expect(panel.getByTestId('live-counts')).toContainText('1 not replayable');
});

test('the screenshot hint is there until a screenshot exists, and discarding one puts focus on the button that takes another', async ({ panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  const hint = panel.getByText('Take a screenshot before you stop.', { exact: false });
  const capture = panel.getByTestId('capture-screenshot');
  await capture.click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await expect(capture).not.toHaveAttribute('aria-describedby', /./);
  await panel.getByTestId('discard-screenshot').press('Enter');
  await panel.getByTestId('discard-screenshot-confirm').press('Enter');
  await expect(panel.getByTestId('screenshot-preview')).toHaveCount(0);
  await expect(capture).toBeFocused();
  await expect(hint).toBeVisible();

  await capture.click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
  await stopRecording(panel);
  await panel.getByTestId('discard-screenshot').press('Enter');
  await panel.getByTestId('discard-screenshot-confirm').press('Enter');
  await expect(panel.getByTestId('no-screenshot')).toBeVisible();
  await expect(panel.locator('#screenshot-heading')).toBeFocused();
});

test('a count and its word stay on one line in a history row', async ({ panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await stopRecording(panel);
  await panel.getByTestId('back').click();
  const counts = panel.getByTestId('history-item').locator('.history-meta .nowrap');
  await expect(counts).toHaveText(['1 step', '0 errors']);
  for (const count of await counts.all()) await expect(count).toHaveCSS('white-space', 'nowrap');
});

test('start, pause, resume and stop are announced without adding a status role', async ({ panel, site }) => {
  await skipOnboarding(panel);
  const said = panel.getByTestId('announcer');
  await expect(said).toHaveAttribute('aria-live', 'polite');
  await expect(said).not.toHaveAttribute('role', /./);
  await expect(said).toHaveText('');
  await startRecording(panel);
  await expect(said).toHaveText('Recording started.');
  await panel.getByTestId('pause').click();
  await expect(said).toHaveText('Recording paused.');
  // The live counts stay mounted and the announcements carry on while the privacy view is open.
  await panel.getByRole('button', { name: 'Privacy & permissions' }).click();
  await expect(panel.getByTestId('live-counts')).toContainText('steps');
  await panel.getByRole('button', { name: 'Back to recording' }).click();
  await panel.getByTestId('resume').click();
  await expect(said).toHaveText('Recording resumed.');
  await site.getByTestId('checkout').click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await stopRecording(panel);
  await expect(said).toHaveText('Recording stopped.');
  await panel.getByTestId('copy-markdown').click();
  await expect(panel.locator('[role="status"]')).toHaveCount(0);
  await expect(panel.locator('.toast')).toContainText('Report copied as Markdown');
});

test('a pause or resume the page is slow to confirm is announced', async ({ context, panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  const worker = await serviceWorker(context);
  await worker.evaluate(() => {
    const debuggerApi = chrome.debugger as unknown as { sendCommand: (...args: unknown[]) => Promise<unknown> };
    const original = debuggerApi.sendCommand.bind(chrome.debugger);
    debuggerApi.sendCommand = (target, method, params) => method === 'Runtime.evaluate' && String((params as { expression?: string })?.expression).includes('setPaused(')
      ? new Promise(resolve => setTimeout(resolve, 2500)).then(() => original(target, method, params))
      : original(target, method, params);
  });
  const said = panel.getByTestId('announcer');
  await panel.getByTestId('pause').click();
  await expect(said).toContainText('Waiting for the page to confirm the pause.');
  await expect(said).toHaveText('Recording paused.');
  await panel.getByTestId('resume').click();
  await expect(said).toHaveText('Waiting for the page to confirm that capture resumed. Actions before it does may be missing.');
  await expect(said).toHaveText('Recording resumed.');
});

test('focus moves to the heading of each new view, and nowhere when the panel opens', async ({ panel, site }) => {
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await expect(panel.locator('body')).toBeFocused();
  await panel.getByTestId('onboarding-done').press('Enter');
  const home = panel.getByRole('heading', { name: 'Record this tab' });
  await expect(home).toBeFocused();
  await expect(home).toHaveCSS('outline-style', 'solid');
  await panel.reload();
  await expect(panel.getByTestId('start')).toBeEnabled();
  await expect(panel.locator('body')).toBeFocused();

  await panel.getByTestId('start').click();
  const status = panel.getByRole('heading', { level: 2, name: 'Recording', exact: true });
  await expect(status).toBeFocused();
  await expect(status).toHaveCSS('outline-style', 'none');   // a mouse press caused this change, so no outline is drawn
  await panel.getByRole('button', { name: 'Privacy & permissions' }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Turn a bug into a report and a test draft' })).toBeFocused();
  await panel.getByRole('button', { name: 'Back to recording' }).press('Enter');
  await expect(status).toBeFocused();
  await expect(status).toHaveCSS('outline-style', 'solid');
  await site.getByTestId('checkout').click();
  await stopRecording(panel);
  const review = panel.getByRole('heading', { name: /Review recording/ });
  await expect(review).toBeFocused();
  await expect(review).toHaveCSS('outline-style', 'none');
  await panel.getByTestId('back').press('Enter');
  await expect(home).toBeFocused();
  await panel.getByTestId('open-session').press('Enter');
  await expect(review).toBeFocused();
  await expect(review).toHaveCSS('outline-style', 'solid');
  await panel.getByRole('button', { name: 'Privacy & permissions' }).press('Enter');
  await panel.getByTestId('onboarding-done').press('Enter');
  await expect(review).toBeFocused();
  await panel.getByTestId('delete-session').press('Enter');
  await panel.getByTestId('delete-session-confirm').press('Enter');
  await expect(home).toBeFocused();
});

test('deleting a history row moves focus to its neighbour, then to the history heading', async ({ panel }) => {
  await skipOnboarding(panel);
  for (let index = 0; index < 3; index++) {
    await startRecording(panel);
    await stopRecording(panel);
    await panel.getByTestId('back').click();
  }
  const rows = panel.getByTestId('open-session');
  const remove = async (index: number) => {
    const row = panel.getByTestId('history-item').nth(index);
    await row.getByTestId('delete-session').press('Enter');
    await row.getByTestId('delete-session-confirm').press('Enter');
  };
  await remove(1);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toBeFocused();   // the row that moved up
  await remove(1);
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toBeFocused();   // the one above, when the last row goes
  await remove(0);
  await expect(panel.getByTestId('empty-history')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Session history' })).toBeFocused();
});

test('the typed-text switch is named by its title and described by its help', async ({ panel }) => {
  await skipOnboarding(panel);
  const control = panel.getByRole('switch');
  await expect(control).toHaveAccessibleName('Record typed text for this session');
  await expect(control).toHaveAccessibleDescription(/^Off by default\./);
});

test('export file names use the local time of the start, like the panel', async ({ panel, site }) => {
  await checkout(panel, site);
  const session = (await readDb(panel)).sessions[0];
  const local = await panel.evaluate(iso => {
    const at = new Date(iso);
    const two = (value: number) => String(value).padStart(2, '0');
    return `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  }, session.startedAt);
  expect((await downloadText(panel, 'export-json')).name).toBe(`bugreel-${local}-${session.id.slice(0, 8)}.recording.json`);
});

test('a recording interrupted while the panel was closed is reported on Home until it is opened', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByRole('button', { name: 'Load missing' }).click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await panel.evaluate(() => chrome.storage.session.clear());
  await stopServiceWorker(context, panel);
  await panel.reload();
  const notice = panel.getByTestId('interrupted-notice');
  await expect(notice).toContainText('Your last recording was interrupted');
  await expect(notice).toContainText('does not resume recordings automatically');
  await panel.getByTestId('open-interrupted').press('Enter');
  await expect(panel.getByRole('heading', { name: /Review recording/ })).toBeFocused();
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('history-item')).toHaveCount(1);
  await expect(notice).toHaveCount(0);
});

test('an interruption seen in the panel is not repeated on Home', async ({ panel, site, server }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByRole('link', { name: 'Leave site' }).click();
  await site.waitForURL(`${server.otherOrigin}/second.html`);
  await expect(panel.getByTestId('interruption')).toBeVisible();
  await panel.getByTestId('back').click();
  await expect(panel.getByTestId('history-item')).toHaveCount(1);
  await expect(panel.getByTestId('interrupted-notice')).toHaveCount(0);
});

test('a page Chrome does not allow is said plainly, without the masked address', async ({ panel, site }) => {
  await site.goto('chrome://version');
  await skipOnboarding(panel);
  await panel.goto(panel.url().replace(/tab=\d+/, `tab=${await tabIdFor(panel, 'chrome://version/')}`));
  const notice = panel.getByTestId('unsupported-reason');
  await expect(notice.locator('.notice-title')).toHaveText('This page cannot be recorded');
  await expect(notice).toContainText('Chrome does not allow extensions to record chrome:// pages.');
  await expect(notice).not.toContainText('browser settings');
  await expect(panel.getByTestId('target')).not.toContainText('[omitted]');
});
