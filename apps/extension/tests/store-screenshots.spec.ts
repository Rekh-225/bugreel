import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, extensionIdOf, tabIdFor, test } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Regenerates docs/extension/store/*.png (1280x800) from the built extension and the synthetic demo site. Each image
// composes the demo page (880 px) with the panel at real side-panel width (400 px), the way Chrome shows them side by
// side. They are real captures of the page and the panel UI, not of Chrome's own window chrome. Run with:
// npm run ext:store-shots. Skipped in the normal suite.

test.skip(process.env.BUGREEL_STORE_SHOTS !== '1', 'set BUGREEL_STORE_SHOTS=1 to regenerate store screenshots');

let child: ChildProcess;
const port = 4391;
const origin = `http://127.0.0.1:${port}`;
const out = path.resolve('docs', 'extension', 'store');
const PAGE_WIDTH = 880;
const PANEL_WIDTH = 400;
const HEIGHT = 800;

test.beforeAll(async () => {
  await fs.mkdir(out, { recursive: true });
  child = spawn(process.execPath, [path.resolve('apps/extension/demo/serve.mjs')], { env: { ...process.env, BUGREEL_DEMO_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>(resolve => child.stdout!.on('data', data => { if (String(data).includes('BugReel demo site')) resolve(); }));
});
test.afterAll(() => { child?.kill(); });

async function compose(context: BrowserContext, site: Page, panel: Page, name: string) {
  await panel.waitForTimeout(250);
  const [left, right] = await Promise.all([site.screenshot(), panel.screenshot()]);
  const canvas = await context.newPage();
  await canvas.setViewportSize({ width: PAGE_WIDTH + PANEL_WIDTH, height: HEIGHT });
  await canvas.setContent(`<body style="margin:0;display:flex;background:#d4d9dc">
    <img style="width:${PAGE_WIDTH}px;height:${HEIGHT}px" src="data:image/png;base64,${left.toString('base64')}">
    <img style="width:${PANEL_WIDTH}px;height:${HEIGHT}px;border-left:1px solid #c3cacd;box-sizing:border-box" src="data:image/png;base64,${right.toString('base64')}"></body>`);
  await canvas.screenshot({ path: path.join(out, `${name}.png`) });
  await canvas.close();
}

test('store screenshots', async ({ context }) => {
  test.setTimeout(120_000);
  const extensionId = await extensionIdOf(context);
  const site = context.pages()[0] ?? await context.newPage();
  await site.setViewportSize({ width: PAGE_WIDTH, height: HEIGHT });
  await site.goto(`${origin}/`);
  const panel = await context.newPage();
  await panel.setViewportSize({ width: PANEL_WIDTH, height: HEIGHT });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tab=${await tabIdFor(panel, `${origin}/`)}`);
  await expect(panel.getByTestId('onboarding')).toBeVisible();
  await compose(context, site, panel, '1-onboarding');
  await skipOnboarding(panel);
  await compose(context, site, panel, '2-start');
  await startRecording(panel);
  await site.getByLabel('Full name').fill('Ada Example');
  await site.getByLabel('Coupon code').fill('SAVE20');
  await site.getByLabel('Password').pressSequentially('demo-password');
  await site.getByLabel('Size').selectOption('m');
  await site.getByTestId('checkout').click();
  await expect(site.locator('#result')).toHaveText('Checkout failed (HTTP 500)');
  await expect(panel.getByTestId('live-counts')).toContainText('1 network errors');
  await panel.getByTestId('capture-screenshot').click();
  await expect(panel.getByTestId('screenshot-preview')).toBeVisible();
  await site.screenshot({ path: path.join(out, '3-demo-page-while-recording.png') });
  await compose(context, site, panel, '4-recording');
  await stopRecording(panel);
  await panel.getByTestId('title').fill('Checkout fails after applying a coupon');
  await panel.getByTestId('expected').fill('The order is placed and a confirmation is shown.');
  await panel.getByTestId('actual').fill('An error message appears and POST /api/checkout returns HTTP 500.');
  await panel.getByTestId('evidence-item').filter({ hasText: 'POST → HTTP 500' }).getByTestId('signature').check();
  await panel.evaluate(() => window.scrollTo(0, 0));
  await compose(context, site, panel, '5-review');
  await panel.evaluate(() => document.getElementById('export')!.scrollIntoView({ block: 'start' }));
  await compose(context, site, panel, '6-export');
  await panel.evaluate(() => document.getElementById('evidence')!.scrollIntoView({ block: 'start' }));
  await compose(context, site, panel, '7-evidence');
});
