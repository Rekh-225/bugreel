import { activeState, captureReads, expect, interactions, readDb, serviceWorker, test, trapCaptureReads, trapCaptureTextReads, waitForEvents } from './fixtures/extension';
import { downloadText, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';
import { LABELLED_FIELDS } from './fixtures/server';

// Value reads are detected inside BugReel's isolated capture world (trapCaptureReads), where the capture script runs.
// Throwing traps make any read fail loudly and break the event it belonged to; counting traps on fields that may be
// read are positive controls proving the detector observes real reads.

const fills = (events: any[]) => interactions(events).filter(step => step.type === 'input' || step.type === 'change'); // eslint-disable-line @typescript-eslint/no-explicit-any
const SENSITIVE = ['pw', 'email', 'ssn', 'unlock'];

test.beforeEach(async ({ site, server }) => { await site.goto(server.url('/privacy.html')); });

test('with value recording off, no field value is ever read: typing, blur, debounce, pause, and stop paths', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  await trapCaptureReads(context, [...SENSITIVE, 'trapped', 'notes'], true);

  await site.getByLabel('Password').pressSequentially('hunter2-secret');
  await site.keyboard.press('Tab');                          // blur -> change before the debounce fires
  await site.getByLabel('Email').pressSequentially('alice@example.com');
  await site.waitForTimeout(800);                            // debounce flush
  await site.keyboard.press('Tab');                          // change after the flush must not duplicate or read
  await site.getByLabel('Trapped text').pressSequentially('ordinary text, recording off');
  await site.waitForTimeout(800);
  await site.getByLabel('Social security number').pressSequentially('123-45-6789');
  await site.getByRole('button', { name: 'Do nothing' }).click();   // click flushes the pending SSN edit

  await panel.getByTestId('pause').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Paused');
  await site.getByLabel('Notes').pressSequentially('typed while paused');
  await site.waitForTimeout(800);
  await site.keyboard.press('Tab');
  await panel.getByTestId('resume').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  await site.getByLabel('Notes').click();
  await site.keyboard.press('Tab');                          // blur after resume: the paused edit is not reported

  await site.getByLabel('Trapped text').pressSequentially('!');   // still pending when Stop arrives
  const reads = await captureReads(context);
  await stopRecording(panel);

  expect(reads).toEqual([]);
  const events = (await readDb(panel)).events.filter(event => event.sessionId === sessionId);
  const typed = fills(events);
  expect(typed.map(step => [step.selector.value, step.valueOmitted])).toEqual([
    ['Password', 'password'], ['Email', 'sensitive'], ['Trapped text', 'not-recorded'], ['Social security number', 'sensitive'], ['Trapped text', 'not-recorded'],
  ]);
  expect(typed.every(step => step.value === undefined)).toBe(true);
  const stored = JSON.stringify(events);
  for (const secret of ['hunter2', 'alice@example.com', 'ordinary text', '123-45-6789', 'typed while paused']) expect(stored).not.toContain(secret);
  await expect(panel.getByTestId('step')).toHaveText([/Open \/privacy\.html/, /Enter \[password omitted\] in Password/, /Enter \[sensitive value omitted\] in Email/, /Enter \[value not recorded\] in Trapped text/, /Enter \[sensitive value omitted\] in Social security number/, /Click Do nothing/, /Enter \[value not recorded\] in Trapped text/]);
});

test('with value recording on, only fields that will be transmitted are read, and blur does not duplicate a flushed edit', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues: true });
  const sessionId = (await activeState(panel))!.sessionId;
  await trapCaptureReads(context, SENSITIVE, true);
  await trapCaptureReads(context, ['notes'], false);

  await site.getByLabel('Notes').pressSequentially('SAVE20');
  await site.waitForTimeout(800);                            // debounce flush reads and reports the value once
  await site.keyboard.press('Tab');                          // change after flush: no second report
  await site.getByLabel('Password').pressSequentially('hunter2-secret');
  await site.keyboard.press('Tab');
  await site.getByLabel('Email').pressSequentially('alice@example.com');
  await site.waitForTimeout(800);
  await site.getByLabel('Notes').focus();
  await site.keyboard.press('End');
  await site.keyboard.type(' plus');
  const reads = await captureReads(context);
  await stopRecording(panel);                                // Stop flushes the pending Notes edit

  // Positive control: the detector sees the one allowed read; sensitive fields are never read.
  expect(reads).toEqual(['notes']);
  const events = await waitForEvents(panel, sessionId, list => fills(list).length >= 4);
  expect(fills(events).map(step => [step.selector.value, step.value ?? null, step.valueOmitted ?? null])).toEqual([
    ['Notes', 'SAVE20', null], ['Password', null, 'password'], ['Email', null, 'sensitive'], ['Notes', 'SAVE20 plus', null],
  ]);
  const stored = JSON.stringify(events);
  expect(stored).not.toContain('hunter2');
  expect(stored).not.toContain('alice@example.com');
});

test('a value getter that throws cannot break sensitive-field capture or leak through a different code path', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues: true });
  const sessionId = (await activeState(panel))!.sessionId;
  await trapCaptureReads(context, SENSITIVE, true);
  // Enter inside a form-less field takes the keydown path; paste takes the input path; both must stay read-free.
  await site.getByLabel('Password').pressSequentially('abc');
  await site.keyboard.press('Enter');
  await site.getByLabel('Social security number').focus();
  await site.evaluate(() => { document.execCommand('insertText', false, '999-99-9999'); });
  await site.waitForTimeout(800);
  const events = await waitForEvents(panel, sessionId, list => fills(list).length >= 2);
  expect(await captureReads(context)).toEqual([]);
  expect(fills(events).map(step => step.valueOmitted)).toEqual(['password', 'sensitive']);
  expect(interactions(events).some(step => step.type === 'submit')).toBe(true);
  await stopRecording(panel);
});

test('Enter handled by the page reports the step but reads no protected field, and nothing with value recording off', async ({ context, panel, site, server }) => {
  await site.goto(server.url('/lost-steps'));
  await skipOnboarding(panel);
  for (const recordValues of [true, false]) {
    await startRecording(panel, { recordValues });
    const sessionId = (await activeState(panel))!.sessionId;
    await trapCaptureReads(context, ['pw', 'email', 'case'], true);
    await trapCaptureReads(context, ['tag', 'volume'], false);
    for (const [label, text] of [['Password', 'hunter2-secret'], ['Email', 'alice@example.com'], ['Case', 'zebra file'], ['Tag', 'blue']]) {
      await site.getByLabel(label).pressSequentially(text);
      await site.keyboard.press('Enter');
    }
    await site.getByLabel('Volume').press('End');
    await site.waitForTimeout(800);
    // Positive control: the ordinary fields are read once each, and only when values are recorded.
    expect(await captureReads(context, true)).toEqual(recordValues ? ['tag', 'volume'] : []);
    await stopRecording(panel);
    const events = (await readDb(panel)).events.filter(event => event.sessionId === sessionId);
    const ordinary = (value: string) => recordValues ? value : 'not-recorded';
    expect(interactions(events).slice(1).map(step => [step.type, step.selector.value, step.valueOmitted ?? step.value])).toEqual([
      ['input', 'Password', 'password'], ['submit', 'Password', undefined], ['input', 'Email', 'sensitive'], ['submit', 'Email', undefined],
      ['input', 'Case', 'sensitive'], ['submit', 'Case', undefined], ['input', 'Tag', ordinary('blue')], ['submit', 'Tag', undefined], ['input', 'Volume', ordinary('100')],
    ]);
    for (const secret of ['hunter2', 'alice@example.com', 'zebra']) expect(JSON.stringify(events)).not.toContain(secret);
    await panel.getByTestId('back').click();
    await site.reload();
  }
});

test('a field identified as a password stays protected after the page reveals it as text, also when the reveal precedes the report', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues: true });
  const sessionId = (await activeState(panel))!.sessionId;
  await trapCaptureReads(context, ['unlock', 'notes'], false);
  const unlock = site.getByLabel('Unlock word');

  await unlock.pressSequentially('abc-first');
  await site.waitForTimeout(800);                            // reported while still type=password
  await site.getByRole('button', { name: 'Show' }).click();  // the page's "show password" toggle
  await expect(unlock).toHaveAttribute('type', 'text');
  await unlock.pressSequentially('def-revealed');
  await site.waitForTimeout(800);
  await site.getByRole('button', { name: 'Show' }).click();  // hidden again
  await expect(unlock).toHaveAttribute('type', 'password');
  await unlock.pressSequentially('ghi-pending');
  await site.evaluate(() => { (document.getElementById('unlock') as HTMLInputElement).type = 'text'; }); // revealed before the debounce
  await site.waitForTimeout(800);
  await site.getByLabel('Notes').pressSequentially('visible note');
  await site.waitForTimeout(800);

  const reads = await captureReads(context);
  expect(reads.filter(id => id === 'unlock')).toEqual([]);
  expect(reads).toContain('notes');                          // positive control
  const events = await waitForEvents(panel, sessionId, list => fills(list).some(step => step.selector.value === 'Notes'));
  expect(fills(events).filter(step => step.selector.value === 'Unlock word').map(step => step.valueOmitted ?? step.value)).toEqual(['password', 'password', 'password']);
  const stored = JSON.stringify(events);
  for (const secret of ['abc-first', 'def-revealed', 'ghi-pending']) expect(stored).not.toContain(secret);
  await stopRecording(panel);
});

test('Paused is shown only after the page confirms it; until then the page may still read allowed fields, and nothing it sends is stored', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues: true });
  const sessionId = (await activeState(panel))!.sessionId;
  await trapCaptureReads(context, ['notes', 'trapped'], false);
  // Deliver the page's pause command 4.5 s late: past the worker's 3 s command timeout, like a busy or hung page.
  await (await serviceWorker(context)).evaluate(() => {
    const debuggerApi = chrome.debugger as unknown as { sendCommand: (...args: unknown[]) => Promise<unknown> };
    const original = debuggerApi.sendCommand.bind(chrome.debugger);
    debuggerApi.sendCommand = (target, method, params) => method === 'Runtime.evaluate' && String((params as { expression?: string })?.expression).includes('setPaused(true)')
      ? new Promise(resolve => setTimeout(resolve, 4500)).then(() => original(target, method, params))
      : original(target, method, params);
  });

  await panel.getByTestId('pause').click();
  await site.getByLabel('Notes').pressSequentially('typed before the page paused');
  await site.waitForTimeout(800);
  const unconfirmedReads = await captureReads(context, true);
  const unconfirmedStatus = await panel.getByTestId('recording-status').textContent();
  // The page script is still active until it acknowledges, so the UI must not claim that capture is paused.
  expect(unconfirmedReads).toContain('notes');
  expect(unconfirmedStatus).toBe('Pausing…');
  await expect(panel.getByTestId('pause-unconfirmed')).toBeVisible();

  await expect(panel.getByTestId('recording-status')).toHaveText('Paused', { timeout: 10_000 });
  await expect(panel.getByTestId('pause-unconfirmed')).toHaveCount(0);
  await captureReads(context, true);
  await site.getByLabel('Notes').pressSequentially(' and after');
  await site.waitForTimeout(800);
  await site.keyboard.press('Tab');
  expect(await captureReads(context)).toEqual([]);           // confirmed pause: nothing is read at the source

  await panel.getByTestId('resume').click();
  await expect(panel.getByTestId('recording-status')).toHaveText('Recording');
  await site.getByLabel('Trapped text').pressSequentially('after resume');
  await site.waitForTimeout(800);
  expect(await captureReads(context)).toContain('trapped');  // capture resumed
  await stopRecording(panel);
  const stored = JSON.stringify((await readDb(panel)).events.filter(event => event.sessionId === sessionId));
  expect(stored).not.toContain('typed before the page paused');
  expect(stored).not.toContain('and after');
});

for (const recordValues of [false, true]) {
  test(`text typed in an editor never names an element or a step, with value recording ${recordValues ? 'on' : 'off'}`, async ({ context, panel, site, server }) => {
    await site.goto(server.url('/editor.html'));
    await skipOnboarding(panel);
    await startRecording(panel, { recordValues });
    const sessionId = (await activeState(panel))!.sessionId;
    await trapCaptureTextReads(context, ['editor', 'line', 'chip', 'plaintext', 'summary', 'message', 'aria-box', 'card-title']);

    const typed = 'zebra salary 90k';
    await site.locator('#line').click();
    await site.keyboard.type(typed);
    await site.locator('#plaintext').click();
    await site.keyboard.type(typed);
    await site.locator('#summary').click();
    await site.keyboard.type(typed);
    await site.locator('shadow-editor div').click();
    await site.keyboard.type(typed);
    await site.getByLabel('Message').pressSequentially('walrus note');
    await site.waitForTimeout(5200);                         // past the 5 s limit on repeated notices for one editor
    await site.locator('#line').click();
    await site.keyboard.press('End');
    await site.keyboard.type('!');
    // Clicks on the editor's surroundings, on a widget inside it, and on elements labelled by it.
    await site.locator('#card').click({ position: { x: 5, y: 5 } });
    await site.locator('#plain').click({ position: { x: 5, y: 5 } });
    for (const id of ['chip', 'aria-box', 'publish']) await site.locator(`#${id}`).click();
    await expect(site.locator('#chip')).toHaveText(`${typed}!`);
    await expect(site.locator('#aria-box')).toHaveText(`${typed}!`);
    expect(await site.locator('#message').evaluate(node => node.textContent)).toBe('walrus note');

    const events = await waitForEvents(panel, sessionId, list => interactions(list).filter(step => step.type === 'click').length >= 5);
    const reads = await captureReads(context);
    await stopRecording(panel);

    const stored = JSON.stringify((await readDb(panel)).events);
    const labels = [...await panel.getByTestId('step').allTextContents(), ...await panel.getByTestId('unsupported').allTextContents()].join('\n');
    const exports = [];
    for (const id of ['export-markdown', 'export-json', 'export-playwright']) exports.push((await downloadText(panel, id)).text);
    for (const text of [stored, labels, ...exports]) {
      expect(text).toContain('rich-text editor');
      expect(text).not.toContain('zebra');
      if (!recordValues) expect(text).not.toContain('walrus');
    }

    expect(new Set(reads)).toEqual(new Set(['card-title'])); // positive control: only the text outside the editors is read
    const notices = events.filter(event => event.kind === 'unsupported').map(event => event.item.description);
    expect(notices.filter(text => text === 'Typing in the rich-text editor cannot be replayed')).toHaveLength(3);
    expect(notices).toContain('Typing in the rich-text editor "Summary" cannot be replayed');
    const clicks = interactions(events).filter(step => step.type === 'click');
    expect(clicks.map(step => [step.selector.value, step.element.text ?? null])).toEqual(expect.arrayContaining([['#card', 'Comments'], ['#plain', null], ['#chip', null], ['#aria-box', null], ['Publish', 'Publish']]));
    expect(fills(events).map(step => [step.selector.value, step.value ?? null])).toEqual([['Message', recordValues ? 'walrus note' : null]]);
  });
}

test('with value recording on, plain inputs that only a label identifies as contact, code, or payment fields are never read', async ({ context, panel, site, server }) => {
  await site.goto(server.url('/fields.html'));
  await skipOnboarding(panel);
  await startRecording(panel, { recordValues: true });
  const sessionId = (await activeState(panel))!.sessionId;
  const ordinary = ['Home address', 'Full name', 'Passenger name'];
  const ids = (labels: string[]) => labels.map(label => `f${LABELLED_FIELDS.indexOf(label)}`);
  const sensitive = LABELLED_FIELDS.filter(label => !ordinary.includes(label));
  await trapCaptureReads(context, ids(sensitive), true);
  await trapCaptureReads(context, ids(ordinary), false);
  for (const label of LABELLED_FIELDS) await site.getByLabel(label).fill(`typed in ${label}`);
  await site.waitForTimeout(800);
  expect(await captureReads(context)).toEqual(ids(ordinary)); // positive control: the ordinary fields are read once each
  const events = await waitForEvents(panel, sessionId, list => fills(list).length >= LABELLED_FIELDS.length);
  await stopRecording(panel);
  expect(fills(events).map(step => [step.selector.value, step.value ?? step.valueOmitted])).toEqual(LABELLED_FIELDS.map(label => [label, ordinary.includes(label) ? `typed in ${label}` : 'sensitive']));
});
