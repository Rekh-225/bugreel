import { activeState, captureReads, expect, interactions, readDb, serviceWorker, test, trapCaptureReads, waitForEvents } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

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
