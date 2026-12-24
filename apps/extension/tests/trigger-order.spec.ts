import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { activeState, expect, tabIdFor, test, waitForEvents } from './fixtures/extension';
import { downloadText, runDraft, skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// One click changes the address in the page and fails at once. A draft that starts to observe only before the wait for
// the new address, after the click has run, misses the failure while the bug is present.

const page = `<!doctype html><title>Orders</title><h1>Orders</h1><button>Save order</button><script>
document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/orders/saved'); console.error('Order could not be saved'); fetch('/api/orders', { method: 'POST' }); });
</script>`;

test('a click that changes the address and fails at once: the draft observes before the click and passes', async ({ panel, site }, testInfo) => {
  test.setTimeout(120_000);
  const server = http.createServer((request, response) => {
    if (request.url === '/api/orders') { response.writeHead(500); return response.end(); }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(page);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/orders`;
    await site.goto(url);
    await panel.goto(panel.url().replace(/tab=\d+/, `tab=${await tabIdFor(panel, url)}`));
    await skipOnboarding(panel);
    await startRecording(panel);
    const sessionId = (await activeState(panel))!.sessionId;
    await site.getByRole('button', { name: 'Save order' }).click();
    await waitForEvents(panel, sessionId, list => list.some(event => event.kind === 'network') && list.some(event => event.kind === 'console'));
    await stopRecording(panel);
    for (const [name, text, listener] of [['http', 'HTTP 500', "page.on('response'"], ['console', 'Order could not be saved', "page.on('console'"]]) {
      await panel.getByTestId('evidence-item').filter({ hasText: text }).getByTestId('signature').check();
      const draft = (await downloadText(panel, 'export-playwright')).text;
      const run = await runDraft(testInfo.outputPath(name), draft);
      expect.soft(run.exit, `${name}: ${run.output}`).toBe(0);
      const order = ['1. Open /orders', listener, '2. Click Save order', '3. Wait for navigation to /orders/saved'].map(part => draft.indexOf(part));
      expect.soft(order).not.toContain(-1);
      expect.soft(order).toEqual(order.toSorted((a, b) => a - b));
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
