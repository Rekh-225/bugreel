import { activeState, expect, readDb, sendToWorker, tabIdFor, test } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

test('the first published recording already has a capture world', async ({ panel, site }) => {
  await skipOnboarding(panel);
  const firstContext = panel.evaluate(() => new Promise<number | null>(resolve => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'session' || !changes.active?.newValue) return;
      chrome.storage.onChanged.removeListener(listener);
      resolve((changes.active.newValue as { contextId?: number }).contextId ?? null);
    };
    chrome.storage.onChanged.addListener(listener);
  }));
  await startRecording(panel);
  expect(await firstContext).toEqual(expect.any(Number));
  await site.getByRole('button', { name: 'Log problem' }).click();
  await expect(panel.getByTestId('live-counts')).toContainText('2 steps');
  await stopRecording(panel);
});

test('a failed initial navigation write preserves the interruption and never reports a successful start', async ({ context, panel, site }) => {
  const tabId = await tabIdFor(panel, site.url());
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'events' && value.kind === 'interaction') {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('Simulated storage limit', 'QuotaExceededError');
      }
      return add.call(this, value, key);
    };
  });

  const start = () => sendToWorker(panel, { type: 'start', tabId, recordValues: false });
  await expect(start()).rejects.toThrow(/storage/i);
  expect(await activeState(panel)).toBeNull();
  expect(await panel.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId)).toBe('');
  expect((await readDb(panel)).sessions).toMatchObject([
    { status: 'interrupted', interruption: { reason: 'storage-error' }, counts: { interactions: 0 } },
  ]);
  await expect(site.locator('bugreel-recording-indicator')).toHaveCount(0);
  await start();
  await sendToWorker(panel, { type: 'stop' });
});
