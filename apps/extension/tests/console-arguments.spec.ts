import { assertionGap } from '../../../packages/core/src/index';
import { consoleItem } from '../src/background/transform';
import { activeState, expect, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Playwright prints an object's content and an error's stack; BugReel stores neither. Drafts may only look for the
// text that comes before the first such argument.

const CHECK = 'Check the recorded failure signature (passes while the bug is present)';

test('console.error with an object or an error: the draft passes while it is logged, fails on its check without it, and asserts nothing when no text comes first', async ({ panel, site, server }, testInfo) => {
  test.setTimeout(150_000);
  await site.goto(server.url('/console.html'));
  await skipOnboarding(panel);
  await startRecording(panel);
  const sessionId = (await activeState(panel))!.sessionId;
  for (const name of ['Text and object', 'Error and text', 'Object only']) await site.getByRole('button', { name }).click();
  const events = await waitForEvents(panel, sessionId, list => list.filter(event => event.kind === 'console').length === 3);
  const messages = events.filter(event => event.kind === 'console').map(event => event.item.message);
  expect(messages).toEqual(['Saving the order failed {Object…} after 3 attempts', 'TypeError: Cannot save the order {…} after 3 attempts', '{Object…} while saving the order']);
  await stopRecording(panel);

  const draftFor = async (message: string) => {
    await panel.getByTestId('evidence-item').filter({ hasText: message }).getByTestId('signature').check();
    return (await downloadText(panel, 'export-playwright')).text;
  };
  for (const [index, text] of ['Saving the order failed', 'TypeError: Cannot save the order'].entries()) {
    const draft = await draftFor(messages[index]);
    expect(draft).toContain(`text.includes("${text}")`);
    expect(draft).toContain('the assertion only checks the text before it');
    const present = await runDraft(testInfo.outputPath(`present-${index}`), draft);
    expect(present.exit, present.output).toBe(0);
    const healthy = draft.replace('/console.html")', '/console.html?mode=healthy")');
    expect(healthy).not.toBe(draft);
    const absent = await runDraft(testInfo.outputPath(`absent-${index}`), healthy);
    expect(absent.result!.status, absent.output).toBe('failed');
    expect(absent.result!.steps.filter(step => step.error).map(step => step.title)).toEqual([CHECK]);
  }

  const none = await draftFor(messages[2]);
  expect(none).toContain('does not start with enough text to assert on');
  expect(none).toContain('// TODO: no assertion was generated.');
  expect(none).not.toContain("page.on('console'");
});

test('console arguments become text only where Playwright prints the same text, and stay redacted across arguments', () => {
  const text = (value: string) => ({ type: 'string', value });
  const object = { type: 'object', description: 'Object' };
  const error = (message: string) => ({ type: 'object', subtype: 'error', description: `Error: ${message}\n    at save (app.js:1:1)` });
  const item = (...args: unknown[]) => consoleItem({ type: 'error', args: args as never }, 'c', '2026-09-01T10:00:00.000Z', Date.parse('2026-09-01T10:00:01.000Z'))!;
  for (const [args, message] of [
    [[text('Retries:'), { type: 'number', value: 3 }, { type: 'boolean', value: false }, { type: 'object', subtype: 'null', value: null }, { type: 'undefined' }, { type: 'bigint', unserializableValue: '5n' }, { type: 'symbol', description: 'Symbol(a)' }], 'Retries: 3 false null undefined 5n Symbol(a)'],
    [[text('Items'), { type: 'object', subtype: 'array', description: 'Array(2)' }, { type: 'function', description: 'function save() { return 1 }' }], 'Items {Array(2)…} {function…}'],
    [[text('Save failed'), error('boom')], 'Save failed Error: boom'],
    [[error('boom'), object], 'Error: boom {Object…}'],
    [[text('password:'), object, text('was refused by the server')], 'password: {…} [REDACTED]} was refused by the server'],
    [[error('bad token:'), text('hunter2')], 'Error: bad token: {…} [REDACTED]'],
    [[], '(empty console error)'],
  ] as const) expect(item(...args).message).toBe(message);
  expect(item(text('x'.repeat(990)), object, object).message.length).toBeLessThanOrEqual(1000);

  expect(assertionGap(item(text('Save failed'), object))).toBeNull();
  for (const args of [[object], [text('Failed'), object], [object, text('while saving the order')], []]) expect(assertionGap(item(...args))).toContain('does not start with enough text');
  expect(assertionGap(item(text('alice@example.com')))).toContain('too redacted');
});
