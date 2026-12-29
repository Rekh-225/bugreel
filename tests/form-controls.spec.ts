import { test, expect, chromium, type APIRequestContext, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Session } from '../src/lib/session';

// The server fails only when the control under test was really used, so a replay that skips it sees HTTP 200.
const form = (control: string, value: string) => `<!doctype html><title>Plans</title>${control}
<button type="button" data-testid="save">Save</button><p data-testid="result"></p>
<script>
var extra = '';
document.querySelector('[data-testid="save"]').onclick = async () => {
  const response = await fetch('/api/save', { method: 'POST', body: String(${value}) });
  document.querySelector('[data-testid="result"]').textContent = response.ok ? 'Saved' : 'Save failed';
};
</script>`;
const pages: Record<string, string> = {
  '/select': form('<label>Plan <select name="plan"><option value="basic">Basic</option><option value="pro">Pro</option></select></label>', "document.querySelector('select').value === 'pro'"),
  '/checkbox': form('<label><input type="checkbox"> Gift wrap</label>', "document.querySelector('input').checked"),
  '/radio': form('<label><input type="radio" name="period" value="month" checked> Monthly</label><label><input type="radio" name="period" value="year"> Yearly</label>', "document.querySelector('[value=year]').checked"),
  '/password': form('<input type="password" name="pin">', "document.querySelector('input').value === 'test-secret'"),
  '/date': form('<input type="date" name="due">', "document.querySelector('input').value !== ''"),
  '/plain': form('<div id="tile" onclick="extra=1">Pro tile</div>', 'extra === 1'),
  '/editor': form('<div contenteditable="true" aria-label="Note" style="height:40px"></div>', "document.querySelector('div').textContent !== ''"),
  '/key': form('<input name="tag" onkeydown="if(event.key===\'Enter\')extra=1">', 'extra === 1'),
  '/frame': form('<iframe srcdoc="<button onclick=\'parent.extra=1\'>Inside</button>"></iframe>', 'extra === 1'),
};
let server: http.Server;
let origin = '';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', data => { body += data; }).on('end', () => {
      if (req.url === '/api/save') {
        const failing = body === 'true';
        res.writeHead(failing ? 500 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(failing ? { code: 'SAVE_FAILED' } : { ok: true }));
      } else res.writeHead(pages[req.url!] ? 200 : 404, { 'content-type': 'text/html' }).end(pages[req.url!] ?? '');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

async function recordAndReplay(page: Page, request: APIRequestContext, path: string, act: (target: Page) => Promise<unknown>, verdict: string) {
  const headers = { origin: 'http://127.0.0.1:3000' };
  const { id } = await (await request.post('/api/sessions', { headers, data: { targetUrl: origin + path } })).json();
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
  try {
    const target = browser.contexts()[0].pages()[0];
    await act(target);
    await target.getByTestId('save').click();
    await expect(target.getByTestId('result')).toHaveText('Save failed');
    await page.goto(`/sessions/${id}`);
    await page.getByTestId('stop-recording').click();
    await expect(page.getByTestId('failure-signature')).toHaveText('SAVE_FAILED');
    await page.getByTestId('run-reproduction').click();
    await expect(page.getByTestId('replay-status')).toHaveText(verdict, { timeout: 40_000 });
    return await (await request.get(`/api/sessions/${id}`)).json() as Session;
  } finally {
    await request.post(`/api/sessions/${id}/stop`, { headers });
    await browser.close();
  }
}

for (const [path, label, act] of [
  ['/select', 'Select "pro" in Plan', page => page.locator('select').selectOption('pro')],
  ['/checkbox', 'Check Gift wrap', page => page.getByText('Gift wrap').click()],
  ['/radio', 'Choose Yearly', page => page.getByLabel('Yearly').click()],
] as [string, string, (page: Page) => Promise<unknown>][]) test(`a failure that needs a ${path.slice(1)} is recorded and confirmed`, async ({ page, request }) => {
  test.setTimeout(60_000);
  const session = await recordAndReplay(page, request, path, act, 'REPRODUCTION CONFIRMED');
  expect(session.actions.map(action => action.label)).toEqual([`Open ${path}`, label, 'Click Save']);
  expect(session.missedSteps).toEqual([]);
});

for (const [path, missed, act] of [
  ['/password', 'Text entered in "pin"', page => page.locator('input').pressSequentially('test-secret')],
  ['/date', 'Value set in "due" (date field)', page => page.locator('input').fill('2026-12-29')],
  ['/plain', 'Click on "tile"', page => page.getByText('Pro tile').click()],
  ['/editor', 'Editing "Note"', page => page.getByLabel('Note').pressSequentially('private words')],
  ['/key', 'Enter pressed on "tag"', async page => { await page.locator('input').press('Enter'); await page.waitForTimeout(100); }],
  ['/frame', 'Action inside an embedded frame', page => page.frameLocator('iframe').getByRole('button').click()],
] as [string, string, (page: Page) => Promise<unknown>][]) test(`a missed ${path.slice(1)} step is reported and never NOT REPRODUCED`, async ({ page, request }) => {
  test.setTimeout(60_000);
  const session = await recordAndReplay(page, request, path, act, 'INCOMPLETE RECORDING');
  await expect(page.getByTestId('missed-steps')).toContainText(missed);
  expect(session.latestRun?.status).toBe('incomplete');
  expect(session.latestRun?.message).toContain(missed);
  expect(JSON.stringify(session)).not.toMatch(/test-secret|private words/);
});
