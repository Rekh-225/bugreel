import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFixtureServer, type FixtureServer } from './server';

export const EXTENSION_PATH = path.resolve(__dirname, '..', '..', 'dist');

/**
 * Starts Chromium with the built extension. The worker is normally reported within milliseconds, but on rare launches
 * it never is, however long the test waits. Only such a launch is started again; the tests themselves are not retried.
 */
export async function launchExtension(userDataDir: string) {
  for (let attempt = 1; ; attempt += 1) {
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: process.env.BUGREEL_EXTENSION_HEADED !== '1',
      viewport: { width: 1200, height: 900 },
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
    });
    if (context.serviceWorkers().length || await context.waitForEvent('serviceworker', { timeout: 10_000 }).then(() => true, () => false)) return context;
    await context.close();
    if (attempt === 3) throw new Error('The extension service worker did not start in 3 launches.');
    console.warn(`The extension service worker was not reported. Starting the browser again (launch ${attempt + 1} of 3).`);
  }
}

export async function extensionIdOf(context: BrowserContext) {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  return worker.url().split('/')[2];
}

type Fixtures = { userDataDir: string; context: BrowserContext; extensionId: string; site: Page; panel: Page };

export const test = base.extend<Fixtures, { server: FixtureServer }>({
  server: [async ({}, use) => { const server = await startFixtureServer(); await use(server); await server.close(); }, { scope: 'worker' }],
  userDataDir: async ({}, use) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bugreel-ext-'));
    await use(directory);
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  },
  context: async ({ userDataDir }, use) => {
    const context = await launchExtension(userDataDir);
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => { await use(await extensionIdOf(context)); },
  site: async ({ context, server }, use) => {
    const site = context.pages()[0] ?? await context.newPage();
    await site.goto(server.url('/app.html'));
    await use(site);
  },
  panel: async ({ context, extensionId, site }, use) => {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    const tabId = await tabIdFor(panel, site.url());
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tab=${tabId}`);
    await use(panel);
  },
});
export { expect };

/** Finds a tab ID by URL using chrome.debugger.getTargets (available without the tabs permission). */
export async function tabIdFor(panel: Page, url: string) {
  return panel.evaluate(async target => {
    const targets = await chrome.debugger.getTargets();
    const match = targets.find(item => item.type === 'page' && item.url === target && item.tabId !== undefined);
    if (!match) throw new Error(`No tab for ${target}`);
    return match.tabId!;
  }, url);
}

export async function sendToWorker<T = unknown>(panel: Page, message: Record<string, unknown>): Promise<T> {
  const response = await panel.evaluate(value => chrome.runtime.sendMessage(value), message) as { ok: boolean; value?: T; error?: string };
  if (!response.ok) throw new Error(response.error);
  return response.value as T;
}

/** Reads the extension's IndexedDB directly from an extension page. */
export async function readDb(panel: Page) {
  return panel.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('bugreel'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const all = (store: string) => new Promise<any[]>((resolve, reject) => { const request = db.transaction(store).objectStore(store).getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const result = { sessions: await all('sessions'), events: await all('events'), reviews: await all('reviews'), screenshots: (await all('screenshots')).map(shot => ({ sessionId: shot.sessionId, byteLength: shot.byteLength, width: shot.width, height: shot.height, blobSize: shot.blob.size })) };
    db.close();
    return result;
  });
}

export async function activeState(panel: Page): Promise<{ sessionId: string; status: string } | null> {
  return panel.evaluate(async () => ((await chrome.storage.session.get('active')).active ?? null) as { sessionId: string; status: string } | null);
}

/** Waits until the stored events for a session satisfy a predicate. */
export async function waitForEvents(panel: Page, sessionId: string, predicate: (events: any[]) => boolean, timeout = 10_000) { // eslint-disable-line @typescript-eslint/no-explicit-any
  let events: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  await expect.poll(async () => { events = (await readDb(panel)).events.filter(event => event.sessionId === sessionId); return predicate(events); }, { timeout }).toBe(true);
  return events;
}

export const interactions = (events: any[]) => events.filter(event => event.kind === 'interaction').map(event => event.event); // eslint-disable-line @typescript-eslint/no-explicit-any

export async function serviceWorker(context: BrowserContext) {
  return context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker');
}

/**
 * Evaluates an expression in BugReel's own isolated capture world of the recorded tab, through the extension's
 * debugger session. Page (main-world) scripts cannot observe that world: DOM wrappers and their properties are
 * per world, so a value trap defined by the page never sees reads made by the capture script.
 */
export async function evaluateInCaptureWorld<T = unknown>(context: BrowserContext, expression: string): Promise<T> {
  return (await serviceWorker(context)).evaluate(async source => {
    const { active } = await chrome.storage.session.get('active') as { active?: { tabId: number; contextId?: number } };
    if (active?.contextId === undefined) throw new Error('No active capture world.');
    const response = await chrome.debugger.sendCommand({ tabId: active.tabId }, 'Runtime.evaluate', { expression: source, contextId: active.contextId, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text?: string } };
    if (response.exceptionDetails) throw new Error(`Capture-world evaluation failed: ${response.exceptionDetails.text}`);
    return response.result.value;
  }, expression) as Promise<T>;
}

/**
 * Installs `value` getters on the given fields inside the capture world. Every read by the capture script is recorded;
 * with `throwOnRead` the read also throws, so the event it belonged to cannot be stored either.
 */
export async function trapCaptureReads(context: BrowserContext, ids: string[], throwOnRead: boolean) {
  await evaluateInCaptureWorld(context, `(() => {
    const reads = globalThis.__bugreelTestReads ??= [];
    for (const id of ${JSON.stringify(ids)}) {
      const element = document.getElementById(id);
      let proto = Object.getPrototypeOf(element), native;
      while (proto && !(native = Object.getOwnPropertyDescriptor(proto, 'value'))) proto = Object.getPrototypeOf(proto);
      Object.defineProperty(element, 'value', { configurable: true, get() { reads.push(id); if (${throwOnRead}) throw new Error('value of #' + id + ' was read'); return native.get.call(this); }, set(value) { native.set.call(this, value); } });
    }
    return true;
  })()`);
}

/** Records reads of an element's own text (innerText, textContent) by the capture script, in the same log as trapCaptureReads. */
export async function trapCaptureTextReads(context: BrowserContext, ids: string[]) {
  await evaluateInCaptureWorld(context, `(() => {
    const reads = globalThis.__bugreelTestReads ??= [];
    for (const id of ${JSON.stringify(ids)}) for (const [proto, key] of [[HTMLElement.prototype, 'innerText'], [Node.prototype, 'textContent']]) {
      const native = Object.getOwnPropertyDescriptor(proto, key);
      Object.defineProperty(document.getElementById(id), key, { configurable: true, get() { reads.push(id); return native.get.call(this); } });
    }
    return true;
  })()`);
}

/** Reads recorded by trapCaptureReads and trapCaptureTextReads; `reset` clears them. */
export const captureReads = (context: BrowserContext, reset = false) =>
  evaluateInCaptureWorld<string[]>(context, `(() => { const reads = globalThis.__bugreelTestReads ?? []; const copy = [...reads]; if (${reset}) reads.length = 0; return copy; })()`);

/** Stops the extension service worker through the DevTools protocol to simulate an MV3 idle shutdown. */
export async function stopServiceWorker(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
}
