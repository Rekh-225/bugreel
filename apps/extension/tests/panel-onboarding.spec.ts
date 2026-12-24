import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/extension';
import { skipOnboarding, startRecording } from './fixtures/panel';

// The first-run notice is a consent screen: what has to be known before agreeing must be in view, not only in the DOM.

const onboarding = (panel: Page) => panel.getByTestId('onboarding');
const more = (panel: Page) => panel.getByTestId('onboarding-more');

const VISIBLE = [
  'BugReel records one tab while you reproduce a bug',
  '“Read and change all your data on all websites”',
  '“Access the page debugger backend”',
  'That is the debugger permission, used to capture errors and screenshots.',
  'BugReel attaches only to the tab you choose, from Start recording until you stop.',
  'Pressing Cancel there ends the recording.',
  'Your clicks and form actions (with the labels of what you used), page addresses, console and failed-request errors, and screenshots you take.',
  'Used only for your review and the files you export.',
  'It stays in this browser profile. No network requests, account or telemetry.',
  'Typed text is off unless you turn it on.',
  'Password fields are never recorded.',
  'names and other personal text on the page are not reliably detected.',
  'Screenshots are not redacted at all and show everything on screen.',
];

const LAYERED = [
  'The permission cannot be made optional.',
  'Recording stops if the tab moves to a different site.',
  'a small “BugReel recording” label is added to the page.',
  "Console and network evidence is limited to the recorded page's main frame.",
  'Never read: password values, and fields that look sensitive (email, phone, payment, ID numbers, one-time codes, usernames marked as such by the page).',
  'Typed text is turned on for one session at a time.',
  'Text typed in a rich-text editor is never stored; only a note that typing happened.',
  'While typed text is off, query values and fragments are also hidden in addresses the page creates. Text that becomes part of an address path is not detected.',
  'Not collected: request or response bodies, headers, cookies, page storage.',
  'Also saved: times, window size, Chrome version.',
  'Local processing still handles your data, including anything you choose to include.',
  'Redaction of addresses and messages catches tokens, emails and long numbers.',
  'They show everything on screen, including embedded frames and sensitive text. Each stays out of exports until you review and include it.',
  'Deleting a session removes it from BugReel; files you already exported stay in your downloads folder.',
];

const visibleText = (panel: Page) => onboarding(panel).innerText().then(text => text.replace(/\s+/g, ' '));

test('before agreeing, the facts that matter are on screen without opening anything', async ({ panel }) => {
  await expect(onboarding(panel)).toBeVisible();
  for (const fact of VISIBLE) await expect(onboarding(panel).getByText(fact).first(), fact).toBeVisible();
  await expect(more(panel)).not.toHaveAttribute('open');
  for (const fact of LAYERED) await expect(onboarding(panel).getByText(fact), fact).toBeHidden();
  expect((await visibleText(panel)).split(' ').length).toBeLessThan(230);

  await panel.getByText('More about the permission and your data').click();
  for (const fact of LAYERED) await expect(onboarding(panel).getByText(fact), fact).toBeVisible();
});

test('the button follows the text in the flow of the page and is not pinned to the panel', async ({ panel }) => {
  await panel.setViewportSize({ width: 320, height: 500 });
  await expect(onboarding(panel)).toBeVisible();
  const button = panel.getByTestId('onboarding-done');
  await expect(button).toHaveText('I understand, continue');
  expect(await button.evaluate(element => getComputedStyle(element).position)).toBe('static');
  await expect(button).not.toBeInViewport();
  const text = (await more(panel).boundingBox())!;
  expect((await button.boundingBox())!.y).toBeGreaterThanOrEqual(text.y + text.height);
});

test('opened again from the header, the notice has the detail open', async ({ panel }) => {
  await skipOnboarding(panel);
  await panel.getByRole('button', { name: 'Privacy & permissions' }).click();
  await expect(more(panel)).toHaveAttribute('open');
  for (const fact of [...VISIBLE, ...LAYERED]) await expect(onboarding(panel).getByText(fact).first(), fact).toBeVisible();
  await panel.getByTestId('onboarding-done').click();
  await expect(panel.getByTestId('start')).toBeVisible();
});

test('during a recording the status strip stays above the notice', async ({ panel }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await panel.getByRole('button', { name: 'Privacy & permissions' }).click();
  await expect(more(panel)).toHaveAttribute('open');
  const strip = (await panel.getByTestId('recording-indicator').boundingBox())!;
  expect((await onboarding(panel).boundingBox())!.y).toBeGreaterThan(strip.y);
  await expect(panel.getByRole('button', { name: 'Back to recording' })).toBeVisible();
});
