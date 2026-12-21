import { activeState, expect, readDb, sendToWorker, tabIdFor, test } from './fixtures/extension';
import { skipOnboarding, startRecording } from './fixtures/panel';

test('a failed unsupported event write interrupts capture without reviving the detached recording', async ({ context, panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  const tabId = await tabIdFor(panel, site.url());
  const first = (await activeState(panel))!.sessionId;

  // Fail exactly one append in the worker. Session finalization and the next recording can still write.
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'events' && value.kind === 'unsupported') {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('Simulated storage limit', 'QuotaExceededError');
      }
      return add.call(this, value, key);
    };
  });
  await site.getByLabel('Notes').click();
  await site.keyboard.type('x');
  await expect.poll(async () => (await readDb(panel)).sessions[0]).toMatchObject({
    id: first, status: 'interrupted', interruption: { reason: 'storage-error' }, counts: { unsupported: 0 },
  });

  // Starting another recording goes through the same command queue, so a transient clear cannot pass this check.
  const next = await sendToWorker<{ sessionId: string }>(panel, { type: 'start', tabId, recordValues: false });
  expect(next.sessionId).not.toBe(first);
  expect(await activeState(panel)).toMatchObject({ sessionId: next.sessionId, status: 'recording' });
  await sendToWorker(panel, { type: 'stop' });
  expect(await activeState(panel)).toBeNull();
});
