import {
  buildRecording, generateMarkdown, generatePlaywright, normalizeCapture, validateRecording,
  type Action, type BugReelRecording, type ConsoleItem, type NetworkItem, type RecordedEvent, type UnsupportedStep,
} from '../../../../packages/core/src/index';
import { getEvents, getReview, getScreenshot, getSession, listSessions } from '../shared/db';
import type { ActiveSummary, EventRecord, PanelRequest, PanelResponse, ReviewRecord, ScreenshotRecord, SessionRecord } from '../shared/types';

export async function request<T>(message: PanelRequest): Promise<T> {
  const response = await chrome.runtime.sendMessage(message) as PanelResponse<T> | undefined;
  if (!response) throw new Error('The BugReel background worker did not respond. Try again.');
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

export async function readActive(): Promise<ActiveSummary> {
  const { active } = await chrome.storage.session.get('active');
  if (!active) return null;
  const value = active as NonNullable<ActiveSummary>;
  return { sessionId: value.sessionId, tabId: value.tabId, origin: value.origin, status: value.status, sourcePaused: value.sourcePaused === true, startedAt: value.startedAt };
}

export type SessionData = {
  session: SessionRecord;
  events: RecordedEvent[];
  actions: Action[];
  console: ConsoleItem[];
  network: NetworkItem[];
  unsupported: UnsupportedStep[];
  review: ReviewRecord;
  screenshot: ScreenshotRecord | undefined;
};

export const defaultReview = (sessionId: string): ReviewRecord => ({
  sessionId, title: '', expected: '', actual: '', notes: '', excludedActionIds: [], excludedEvidenceIds: [], failureEvidenceId: null, includeScreenshot: false, updatedAt: new Date().toISOString(),
});

/** Recorded events in the order they happened. Typing is reported after a short delay, so address changes it caused
 *  (live search) are stored first; they move behind it, and in-page ones count as caused by it. */
export function interactionsOf(records: EventRecord[]): RecordedEvent[] {
  const events: RecordedEvent[] = [];
  for (const record of records) {
    if (record.kind !== 'interaction') continue;
    const { event, editedFromMs } = record;
    let index = events.length;
    if (editedFromMs !== undefined) while (index > 0 && events[index - 1].type === 'navigation' && events[index - 1].elapsedMs >= editedFromMs) index--;
    const moved = events.splice(index).map(navigation => ({
      ...navigation, ...(navigation.elapsedMs < event.elapsedMs ? { elapsedMs: event.elapsedMs, timestamp: event.timestamp } : {}), ...(navigation.sameDocument ? { causedByAction: true } : {}),
    }));
    events.push(event, ...moved);
  }
  return events;
}

export async function loadSessionData(sessionId: string): Promise<SessionData | undefined> {
  const [session, records, review, screenshot] = await Promise.all([getSession(sessionId), getEvents(sessionId), getReview(sessionId), getScreenshot(sessionId)]);
  if (!session) return undefined;
  const events = interactionsOf(records);
  return {
    session, events, actions: normalizeCapture(events),
    console: records.flatMap(record => record.kind === 'console' ? [record.item] : []),
    network: records.flatMap(record => record.kind === 'network' ? [record.item] : []),
    unsupported: records.flatMap(record => record.kind === 'unsupported' ? [record.item] : []),
    review: review ?? defaultReview(sessionId),
    screenshot,
  };
}

/** `title` is what the reviewer typed, and empty when they typed none. */
export type HistoryEntry = { session: SessionRecord; steps: number; title: string };

/** Sessions whose review this panel has shown, so Home does not report them as news. Held in memory only. */
export const seenSessions = new Set<string>();

/** Step counts of stopped sessions. Their events no longer change, so each session is read once per open panel. */
const stepCounts = new Map<string, number>();

/** Sessions with the number of steps the review shows, which is lower than the number of stored interactions. */
export async function loadHistory(): Promise<HistoryEntry[]> {
  return Promise.all((await listSessions()).map(async session => {
    const steps = stepCounts.get(session.id) ?? normalizeCapture(interactionsOf(await getEvents(session.id))).length;
    if (session.stoppedAt) stepCounts.set(session.id, steps);
    const title = (await getReview(session.id))?.title.trim() ?? '';
    return { session, steps, title };
  }));
}

/** Recording time so far without the pauses. It stands still while a pause is open. */
export function recordedMs(session: SessionRecord, now: number) {
  const total = now - Date.parse(session.startedAt);
  return Math.max(0, session.gaps.reduce((ms, gap) => ms - ((gap.endElapsedMs ?? total) - gap.startElapsedMs), total));
}

/** The start of every exported file name. Local time, like the times the panel shows. */
export function baseName(session: SessionRecord) {
  const started = new Date(session.startedAt);
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp = `${started.getFullYear()}${two(started.getMonth() + 1)}${two(started.getDate())}-${two(started.getHours())}${two(started.getMinutes())}`;
  return `bugreel-${stamp}-${session.id.slice(0, 8)}`;
}

export type ExportBundle = { recording: BugReelRecording; json: string; markdown: string; playwright: string; screenshotName: string | null };

export function buildExport(data: SessionData): ExportBundle {
  const { session, review } = data;
  if (session.status !== 'completed' && session.status !== 'interrupted') throw new Error('Stop the recording before exporting.');
  const name = baseName(session);
  const screenshotName = data.screenshot && review.includeScreenshot ? `${name}-screenshot.png` : null;
  const excludedEvidence = new Set(review.excludedEvidenceIds);
  const recording = buildRecording({
    generatorVersion: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    session: {
      id: session.id, status: session.status, startedAt: session.startedAt, stoppedAt: session.stoppedAt ?? session.updatedAt,
      interruption: session.interruption, typedValuesRecorded: session.recordValues, browser: session.browser,
      startUrl: session.startUrl, origin: session.origin, viewport: session.viewport,
    },
    events: data.events,
    console: data.console,
    network: data.network,
    unsupported: data.unsupported,
    gaps: session.gaps,
    review: {
      title: review.title, expected: review.expected, actual: review.actual, notes: review.notes,
      excludedActionIds: review.excludedActionIds,
      includedEvidenceIds: [...data.console, ...data.network].map(item => item.id).filter(id => !excludedEvidence.has(id)),
      failureEvidenceId: review.failureEvidenceId,
    },
    screenshot: screenshotName && data.screenshot ? { fileName: screenshotName, mimeType: 'image/png', width: data.screenshot.width, height: data.screenshot.height, byteLength: data.screenshot.byteLength, capturedAt: data.screenshot.capturedAt, pixelsRedacted: false } : null,
  });
  const validation = validateRecording(JSON.parse(JSON.stringify(recording)));
  if (!validation.ok) throw new Error(`The export failed validation: ${validation.errors.slice(0, 3).join('; ')}`);
  return { recording, json: `${JSON.stringify(recording, null, 2)}\n`, markdown: generateMarkdown(recording), playwright: generatePlaywright(recording), screenshotName };
}

export function download(fileName: string, content: string | Blob, type = 'text/plain') {
  const blob = typeof content === 'string' ? new Blob([content], { type: `${type};charset=utf-8` }) : content;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const formatTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatElapsed = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

/** "Today, 7:41 PM", "Yesterday, 9:02 AM", or a short date for older sessions. */
export function formatRelative(iso: string, now = new Date()) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }) + `, ${time}`;
}

/** "42 s", "3 min 05 s", "1 h 02 min". */
export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, '0')} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** Copies text to the clipboard from a user gesture in the panel. */
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* fall back below */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('Copying is not available here. Download the report instead.');
}
