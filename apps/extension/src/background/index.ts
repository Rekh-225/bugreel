import { MAX_CONSOLE, MAX_INTERACTIONS, MAX_NETWORK } from '../shared/limits';
import type { PanelRequest, PanelResponse, ReviewRecord } from '../shared/types';
import { captureScreenshot, deleteSession, describeTab, getActiveSummary, pause, recover, registerListeners, resume, start, stop } from './recorder';
import { deleteScreenshot, putReview } from '../shared/db';

// Listeners must be registered synchronously at the top level so Chrome can wake the worker for them.
registerListeners();
const ready = recover().catch(() => undefined);

chrome.runtime.onInstalled.addListener(() => { void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined); });
chrome.runtime.onStartup.addListener(() => { void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined); });

const isInteger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const isIdList = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(id => isText(id, 100));
const isTimestamp = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

/** Copies the known fields of a review sent by the panel, or returns null if any of them is malformed. */
function parseReview(value: unknown): ReviewRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const { sessionId, title, expected, actual, notes, excludedActionIds, excludedEvidenceIds, failureEvidenceId, includeScreenshot, mainErrorDismissed, updatedAt } = value as Record<keyof ReviewRecord, unknown>;
  if (!isId(sessionId) || !isText(title, 200) || !isText(expected, 5000) || !isText(actual, 5000) || !isText(notes, 5000)) return null;
  if (!isIdList(excludedActionIds, MAX_INTERACTIONS) || !isIdList(excludedEvidenceIds, MAX_CONSOLE + MAX_NETWORK)) return null;
  if (!(failureEvidenceId === null || isText(failureEvidenceId, 100)) || typeof includeScreenshot !== 'boolean' || !isTimestamp(updatedAt)) return null;
  if (mainErrorDismissed !== undefined && typeof mainErrorDismissed !== 'boolean') return null;
  return { sessionId, title, expected, actual, notes, excludedActionIds, excludedEvidenceIds, failureEvidenceId, includeScreenshot, ...(mainErrorDismissed === undefined ? {} : { mainErrorDismissed }), updatedAt };
}

function handle(message: PanelRequest): Promise<unknown> {
  switch (message?.type) {
    case 'getActive': return getActiveSummary();
    case 'describeTab': if (!isInteger(message.tabId)) break; return describeTab(message.tabId);
    case 'start': if (!isInteger(message.tabId) || typeof message.recordValues !== 'boolean') break; return start(message.tabId, message.recordValues);
    case 'pause': return pause();
    case 'resume': return resume();
    case 'stop': return stop();
    case 'captureScreenshot': return captureScreenshot();
    case 'deleteScreenshot': if (!isId(message.sessionId)) break; return deleteScreenshot(message.sessionId);
    case 'deleteSession': if (!isId(message.sessionId)) break; return deleteSession(message.sessionId);
    case 'saveReview': { const review = parseReview(message.review); if (!review) break; return putReview(review, { keepNewer: true }); }
  }
  return Promise.reject(new Error('Unsupported request.'));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only BugReel's own extension pages may control recording. Web pages have no messaging channel
  // (no externally_connectable, no chrome content scripts), and the capture script uses a CDP binding instead.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  // Startup recovery must finish before the panel reads or changes anything.
  ready.then(() => handle(message as PanelRequest)).then(
    value => sendResponse({ ok: true, value } satisfies PanelResponse),
    error => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Request failed.' } satisfies PanelResponse),
  );
  return true;
});
