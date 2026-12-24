import type { Page } from '@playwright/test';
import { activeState, expect, interactions, readDb, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Nothing the user did disappears silently: it becomes a step the draft repeats, or a "not replayable" note.

/* eslint-disable @typescript-eslint/no-explicit-any */
const notes = (events: any[]) => events.filter(event => event.kind === 'unsupported').map(event => event.item.description);
const steps = (events: any[]) => interactions(events).slice(1).map(step => [step.type, step.element?.ariaLabel ?? step.element?.text, step.valueOmitted ?? step.value].filter(Boolean).join(' '));

async function begin(panel: Page, recordValues = false) {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues });
  return (await activeState(panel))!.sessionId;
}

/** The draft with the HTTP 500 as its main error, and the titles of its steps. */
async function failingDraft(panel: Page) {
  await stopRecording(panel);
  await panel.getByTestId('evidence-item').filter({ hasText: 'HTTP 500' }).getByTestId('signature').check();
  const draft = (await downloadText(panel, 'export-playwright')).text;
  return { draft, titles: [...draft.matchAll(/test\.step\("\d+\. (.*?)", async/g)].map(match => JSON.parse(`"${match[1]}"`)) };
}

test.beforeEach(async ({ site, server }) => { await site.goto(server.url('/lost-steps')); });

test('Enter handled by the page: text and key are recorded before the address change they cause, and the draft passes', async ({ panel, site }, testInfo) => {
  test.setTimeout(120_000);
  const sessionId = await begin(panel, true);
  await site.getByLabel('Tag').pressSequentially('blue');
  await site.keyboard.press('Enter');
  await site.getByLabel('Message').pressSequentially('hello team');
  await site.keyboard.press('Enter');
  await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network') && interactions(list).filter(step => step.type === 'submit').length === 2);
  const { draft, titles } = await failingDraft(panel);
  expect(titles).toEqual(['Open /lost-steps', 'Enter "blue" in Tag', 'Press Enter in Tag', 'Enter "hello team" in Message', 'Press Enter in Message', 'Wait for navigation to /lost-steps/sent']);
  const { exit, output } = await runDraft(testInfo.outputPath('draft'), draft);
  expect(exit, output).toBe(0);
});

test('Enter: one step for a form submission, one for a custom control, none for a line break, a note for Ctrl+Enter', async ({ panel, site }) => {
  const sessionId = await begin(panel, true);
  await site.getByLabel('Find').pressSequentially('milk');
  await site.keyboard.press('Enter');                        // Chrome clicks the Search button and submits the form
  await expect(site.locator('#result')).toHaveText('found milk');
  await site.locator('#custom').focus();
  await site.keyboard.press('Enter');
  await site.getByLabel('Message').pressSequentially('one');
  await site.keyboard.press('Shift+Enter');
  await site.keyboard.type('two');
  await site.waitForTimeout(800);
  await site.keyboard.press('Control+Enter');                // the page sends the message and changes the address
  const events = await waitForEvents(panel, sessionId, list => notes(list).length > 0 && steps(list).at(-1) === 'navigation');
  expect(steps(events)).toEqual(['input Find milk', 'submit Find', 'submit Custom action', 'input Message one', 'input Message one\ntwo', 'navigation']);
  expect(notes(events)).toEqual(['Pressed Ctrl+Enter in textarea "Message"; keyboard shortcuts are not replayed']);
  await stopRecording(panel);
});

for (const recordValues of [true, false]) {
  test(`slider and colour field, typed text ${recordValues ? 'on' : 'off'}: the value is the step, and the draft sets it`, async ({ panel, site }, testInfo) => {
    test.setTimeout(120_000);
    const sessionId = await begin(panel, recordValues);
    const box = (await site.getByLabel('Volume').boundingBox())!;
    await site.mouse.move(box.x + 28, box.y + box.height / 2);
    await site.mouse.down();
    await site.mouse.move(box.x + box.width + 20, box.y + box.height / 2, { steps: 8 });
    await site.mouse.up();
    // The native colour picker cannot be driven by automation, and only trusted events are recorded. So the page turns a
    // text field into a colour field while its last trusted input event is still on the way to the capture script.
    await site.evaluate(() => window.addEventListener('input', event => {
      const field = event.target as HTMLInputElement;
      if (field.id === 'accent' && field.value.length === 7) field.type = 'color';
    }, true));
    await site.getByLabel('Accent').press('End');
    await site.keyboard.type('336699');
    await expect(site.getByLabel('Accent')).toHaveAttribute('type', 'color');
    await site.getByRole('button', { name: 'Apply' }).click();
    const events = await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network'));
    expect(interactions(events).find(step => step.element?.ariaLabel === 'Accent').element.inputType).toBe('color');
    const { draft, titles } = await failingDraft(panel);
    const shown = (value: string) => recordValues ? `"${value}"` : '[value not recorded]';
    expect(titles).toEqual(['Open /lost-steps', `Enter ${shown('100')} in Volume`, `Enter ${shown('#336699')} in Accent`, 'Click Apply']);
    if (!recordValues) expect(JSON.stringify(events)).not.toContain('336699');
    // In the draft's fresh page the field is a colour field from the start.
    const source = draft.replace(/( +)(await test\.step\("2\. )/, `$1await page.evaluate(() => { const field = document.getElementById('accent') as HTMLInputElement; field.value = ''; field.type = 'color'; });\n$1$2`);
    const { exit, output } = await runDraft(testInfo.outputPath('draft'), source, { BUGREEL_VALUE_1: '100', BUGREEL_VALUE_2: '#336699' });
    expect(exit, output).toBe(0);
  });
}

test('dialogs: a note says what appeared and how it was answered, and no text of theirs is stored or exported', async ({ panel, site }) => {
  const sessionId = await begin(panel, true);
  const answer = async (button: string, accept: boolean, text?: string) => {
    site.once('dialog', dialog => accept ? dialog.accept(text) : dialog.dismiss());
    await site.getByRole('button', { name: button }).click();
  };
  await answer('Delete item', true);
  await expect(site.locator('#result')).toHaveText('deleted');
  await answer('Delete item', false);
  await expect(site.locator('#result')).toHaveText('kept');
  await answer('Rename item', true, 'giraffe');
  await expect(site.locator('#result')).toHaveText('renamed giraffe');
  const events = await waitForEvents(panel, sessionId, list => notes(list).length === 3);
  expect(notes(events)).toEqual([
    'A confirm dialog appeared and was accepted; dialogs are not replayed', 'A confirm dialog appeared and was dismissed; dialogs are not replayed', 'A prompt dialog appeared and was accepted; dialogs are not replayed',
  ]);
  const state = await panel.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)));
  await stopRecording(panel);
  const exports = [await downloadText(panel, 'export-markdown'), await downloadText(panel, 'export-json'), await downloadText(panel, 'export-playwright')].map(file => file.text);
  for (const text of [state, JSON.stringify(await readDb(panel)), ...exports]) expect(text).not.toMatch(/zebra|giraffe/);
  for (const text of exports) expect(text).toContain('A confirm dialog appeared and was accepted');
  const draft = exports[2];
  expect(draft.indexOf('2. Click Delete item')).toBeLessThan(draft.indexOf('A confirm dialog appeared and was accepted'));
  expect(draft.indexOf('A confirm dialog appeared and was accepted')).toBeLessThan(draft.indexOf('3. Click Delete item'));
});

test('double click and right click: a note names the gesture and the element, never what an editor contains', async ({ panel, site }) => {
  const sessionId = await begin(panel);
  await site.locator('#row').dblclick();
  await expect(site.locator('#result')).toHaveText('editing');
  await site.locator('#row').click({ button: 'right' });
  await site.locator('#editor').click();
  await site.keyboard.type('zebra');
  await site.locator('#editor').dblclick({ position: { x: 12, y: 10 } });
  await site.getByLabel('Find').fill('words');
  await site.getByLabel('Find').dblclick();                  // selects a word in a text field: no note
  await site.getByRole('button', { name: 'Apply' }).click({ button: 'right' });
  const events = await waitForEvents(panel, sessionId, list => notes(list).length >= 5);
  expect(notes(events)).toEqual([
    'Double click on li "Buy milk" cannot be replayed', 'Right click on li "Buy milk" cannot be replayed', 'Typing in the rich-text editor cannot be replayed',
    'Double click on the text editor cannot be replayed', 'Right click on button "Apply" cannot be replayed',
  ]);
  expect(steps(events).filter(step => step === 'click Buy milk')).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain('zebra');
  await stopRecording(panel);
});

test('a dialog still open when the recording stops is noted as well', async ({ panel, site }) => {
  const sessionId = await begin(panel);
  const opened = site.waitForEvent('dialog');
  const click = site.getByRole('button', { name: 'Delete item' }).click();
  const dialog = await opened;
  await panel.getByTestId('stop').click();
  const events = await waitForEvents(panel, sessionId, list => notes(list).length > 0);
  expect(notes(events)).toEqual(['A confirm dialog appeared and was still open when the recording stopped; dialogs are not replayed']);
  await dialog.dismiss();                                    // Chrome answers BugReel's clean-up commands only after that
  await click;
  await expect(panel.getByRole('heading', { name: /Review recording/ })).toBeVisible();
  expect(notes((await readDb(panel)).events)).toHaveLength(1);
});
