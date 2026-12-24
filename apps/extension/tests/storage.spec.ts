import { test, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { startFixtureServer, type FixtureServer } from './fixtures/server';

// Runs the real apps/extension/src/shared/db.ts (types stripped by the TypeScript compiler) in Chromium's IndexedDB.
let server: FixtureServer;
let dbModule: string;
test.beforeAll(async () => {
  server = await startFixtureServer();
  const source = await fs.readFile(path.resolve(__dirname, '../src/shared/db.ts'), 'utf8');
  dbModule = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
});
test.afterAll(async () => { await server.close(); });

type Db = typeof import('../src/shared/db');
type Outcome = { put: boolean | 'error'; review: boolean; session: boolean; order: string[] };

async function loadDb(page: import('@playwright/test').Page) {
  await page.goto(server.url('/second.html'));
  await page.addScriptTag({ type: 'module', content: `${dbModule}\nwindow.__db = { putSession, putReview, getReview, getSession, deleteSessionData, openDb };` });
  await page.waitForFunction(() => '__db' in window);
}

/** Starts a review save and a session deletion in the given order, back to back, and reports the final state. */
function race(page: import('@playwright/test').Page, first: 'put' | 'delete', splitCheck = false) {
  return page.evaluate(async ({ first, splitCheck }) => {
    const db = (window as unknown as { __db: Db }).__db;
    const id = crypto.randomUUID();
    await db.putSession({ id, status: 'completed', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), tabId: 1, startUrl: 'http://127.0.0.1/', origin: 'http://127.0.0.1', recordValues: false, browser: null, viewport: null, interruption: null, gaps: [], counts: { interactions: 0, console: 0, network: 0, unsupported: 0, dropped: 0 }, notes: [], hasScreenshot: false });
    const review = { sessionId: id, title: 'late save', expected: '', actual: '', notes: '', excludedActionIds: [], excludedEvidenceIds: [], failureEvidenceId: null, includeScreenshot: false, updatedAt: new Date().toISOString() };
    const order: string[] = [];
    // Negative control: the existence check and the write in two separate transactions, with the deletion
    // issued after the check has completed and before the write starts.
    const splitPut = async () => {
      const exists = !!(await db.getSession(id));
      if (!exists) return false;
      const deleting = db.deleteSessionData(id).then(() => { order.push('delete'); });
      await deleting;
      const database = await db.openDb();
      await new Promise<void>((resolve, reject) => { const tx = database.transaction('reviews', 'readwrite'); tx.objectStore('reviews').put(review); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
      return true;
    };
    let put: Promise<boolean | 'error'>;
    let del: Promise<void> = Promise.resolve();
    if (splitCheck) put = splitPut();
    else if (first === 'put') {
      put = db.putReview(review).then(value => { order.push('put'); return value; }, () => 'error' as const);
      del = db.deleteSessionData(id).then(() => { order.push('delete'); });
    } else {
      del = db.deleteSessionData(id).then(() => { order.push('delete'); });
      put = db.putReview(review).then(value => { order.push('put'); return value; }, () => 'error' as const);
    }
    const [result] = await Promise.all([put, del]);
    return { put: result, review: !!(await db.getReview(id)), session: !!(await db.getSession(id)), order } satisfies Outcome;
  }, { first, splitCheck });
}

test('putReview checks the session and writes the review in one transaction, so a concurrent deletion cannot leave an orphan', async ({ page }) => {
  await loadDb(page);
  // Save first: the save commits, then the deletion (same stores, so IndexedDB serializes it) removes the review.
  expect(await race(page, 'put')).toEqual({ put: true, review: false, session: false, order: ['put', 'delete'] });
  // Delete first: the save's existence check runs after the deletion committed and skips the write.
  expect(await race(page, 'delete')).toEqual({ put: false, review: false, session: false, order: ['delete', 'put'] });
  // Negative control: splitting check and write into two transactions lets a deletion land in between.
  expect(await race(page, 'put', true)).toMatchObject({ put: true, review: true, session: false });
});
