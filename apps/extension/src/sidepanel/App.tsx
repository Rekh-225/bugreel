import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveSummary, TabDescription } from '../shared/types';
import { readActive, request } from './data';
import { Home } from './Home';
import { PAUSE_UNCONFIRMED, RESUME_UNCONFIRMED, RecordingView } from './RecordingView';
import { ReviewView } from './ReviewView';
import { Icon } from './ui';

const pinnedTab = (() => {
  const value = new URLSearchParams(location.search).get('tab');
  return value && /^\d+$/.test(value) ? Number(value) : null;
})();

/** The tab this panel records: the pinned tab (panel opened as a page) or the active tab of the panel's window. */
function useTargetTab() {
  const [target, setTarget] = useState<TabDescription | null>(null);
  const refresh = useCallback(async () => {
    let tabId = pinnedTab;
    if (tabId === null) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
    }
    if (tabId === null) { setTarget(null); return; }
    setTarget(await request<TabDescription>({ type: 'describeTab', tabId }).catch(() => ({ tabId: tabId!, url: null, title: null, supported: false, reason: 'BugReel cannot read this tab.' })));
  }, []);
  useEffect(() => {
    void refresh();
    const onActivated = () => { void refresh(); };
    const onUpdated = (_tabId: number, change: chrome.tabs.OnUpdatedInfo) => { if (change.status === 'complete' || change.title) void refresh(); };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => { chrome.tabs.onActivated.removeListener(onActivated); chrome.tabs.onUpdated.removeListener(onUpdated); };
  }, [refresh]);
  return { target, refresh };
}

function useActive() {
  const [active, setActive] = useState<ActiveSummary | undefined>(undefined);
  useEffect(() => {
    const load = () => { void readActive().then(setActive); };
    // Wake the worker first so its startup recovery has repaired interrupted sessions before anything is read.
    void request({ type: 'getActive' }).catch(() => undefined).then(load);
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === 'session' && 'active' in changes) load(); };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  return active;
}

/** How long a confirmation may take before its absence is worth announcing. */
const CONFIRM_GRACE_MS = 1000;

/** What to say about the recording, for the live region that outlives the views. Changes only: opening the panel
 *  during a recording says nothing about its start. */
function useRecordingAnnouncements(active: ActiveSummary | undefined) {
  const [message, setMessage] = useState('');
  const known = useRef<boolean | undefined>(undefined);
  const paused = useRef(false);
  const phase = active === undefined ? undefined
    : !active ? 'idle'
      : active.status === 'paused' ? (active.sourcePaused ? 'paused' : 'pausing')
        : active.status === 'recording' ? (active.sourcePaused ? 'resuming' : 'recording')
          : 'stopping';
  useEffect(() => {
    if (phase === undefined) return;
    const before = known.current;
    known.current = phase !== 'idle';
    if (phase === 'idle') {
      paused.current = false;
      if (before) setMessage('Recording stopped.');
      return;
    }
    if (before === false) setMessage('Recording started.');
    if (phase === 'paused') setMessage('Recording paused.');
    if (phase === 'recording' && paused.current) setMessage('Recording resumed.');
    if (phase === 'paused' || phase === 'pausing') paused.current = true;
    if (phase === 'recording') paused.current = false;
    if (phase !== 'pausing' && phase !== 'resuming') return;
    // A confirmation normally arrives at once, and then only the outcome is announced.
    const timer = setTimeout(() => setMessage(phase === 'pausing' ? PAUSE_UNCONFIRMED : RESUME_UNCONFIRMED), CONFIRM_GRACE_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return message;
}

/** Moves focus to the new view's heading when the view changes, so keyboard and screen reader users do not start
 *  again from the top of the document. Nothing moves when the panel opens. `view` is `kind` or `kind:id`. */
function useViewFocus(view: string | null) {
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (view === null) return;
    const from = previous.current;
    previous.current = view;
    if (from === null || from === view) return;
    const main = document.querySelector('main')!;
    const focus = () => {
      const heading = main.querySelector<HTMLElement>(`[data-view-heading="${view.split(':')[0]}"]`);
      if (!heading) return false;
      window.scrollTo(0, 0);
      heading.focus({ preventScroll: true });
      return true;
    };
    if (focus()) return;
    // The review's heading appears once its data has loaded.
    const observer = new MutationObserver(() => { if (focus()) observer.disconnect(); });
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [view]);
}

/** The first-run notice. What the reader has to know before agreeing is in view; mechanics wait in one `details`, which
 *  is open when the screen is read again later. */
function Onboarding({ onDone, revisiting }: { onDone: () => void; revisiting: boolean }) {
  return (
    <div className="onboarding stack" data-testid="onboarding">
      <section className="hero">
        <h2 className="hero-title" tabIndex={-1} data-view-heading="privacy">Turn a bug into a report and a test draft</h2>
        <p className="muted">BugReel records one tab while you reproduce a bug, then helps you export a report, a JSON recording, and an editable Playwright draft.</p>
      </section>

      <section className="card" aria-labelledby="warning-heading">
        <header className="card-head"><h2 id="warning-heading"><Icon name="shield" />Why Chrome warned you</h2></header>
        <p>
          Chrome says BugReel can <strong>“Read and change all your data on all websites”</strong> and <strong>“Access the page debugger backend”</strong>.
          That is the <code>debugger</code> permission, used to capture errors and screenshots.
        </p>
        <ul className="ticks">
          <li>BugReel attaches only to the tab you choose, from <strong>Start recording</strong> until you stop.</li>
          <li>Chrome shows a “started debugging this browser” banner meanwhile. Pressing <strong>Cancel</strong> there ends the recording.</li>
        </ul>
      </section>

      <section className="card" aria-labelledby="data-heading">
        <header className="card-head"><h2 id="data-heading"><Icon name="lock" />What is recorded</h2></header>
        <ul className="ticks">
          <li>Your clicks and form actions (with the labels of what you used), page addresses, console and failed-request errors, and screenshots you take. Used only for your review and the files you export.</li>
          <li>It stays in this browser profile. No network requests, account or telemetry.</li>
          <li>Typed text is off unless you turn it on. Password fields are never recorded.</li>
          <li>Redaction is best-effort: names and other personal text on the page are not reliably detected. Screenshots are not redacted at all and show everything on screen.</li>
        </ul>
      </section>

      <details className="card more" open={revisiting} data-testid="onboarding-more">
        <summary>More about the permission and your data</summary>
        <ul className="ticks">
          <li>The permission cannot be made optional.</li>
          <li>Recording stops if the tab moves to a different site.</li>
          <li>While recording, a small “BugReel recording” label is added to the page.</li>
          <li>Console and network evidence is limited to the recorded page's main frame.</li>
          <li>Never read: password values, and fields that look sensitive (email, phone, payment, ID numbers, one-time codes, usernames marked as such by the page).</li>
          <li>Typed text is turned on for one session at a time.</li>
          <li>Text typed in a rich-text editor is never stored; only a note that typing happened.</li>
          <li>While typed text is off, query values and fragments are also hidden in addresses the page creates. Text that becomes part of an address path is not detected.</li>
          <li>Not collected: request or response bodies, headers, cookies, page storage.</li>
          <li>Also saved: times, window size, Chrome version.</li>
          <li>Local processing still handles your data, including anything you choose to include.</li>
          <li>Redaction of addresses and messages catches tokens, emails and long numbers.</li>
          <li>Screenshots are taken only when you ask. They show everything on screen, including embedded frames and sensitive text. Each stays out of exports until you review and include it.</li>
          <li>Deleting a session removes it from BugReel; files you already exported stay in your downloads folder.</li>
        </ul>
      </details>

      <button className="primary lg block" data-testid="onboarding-done" onClick={onDone}>{revisiting ? 'Done' : 'I understand, continue'}</button>
    </div>
  );
}

export function App() {
  const active = useActive();
  const { target, refresh } = useTargetTab();
  const [onboarded, setOnboarded] = useState<boolean | undefined>(undefined);
  const [showingPrivacy, setShowingPrivacy] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);

  useEffect(() => { void chrome.storage.local.get('onboarded').then(value => setOnboarded(value.onboarded === true)); }, []);
  // When a recording ends for any reason (Stop, interruption, tab closed), open its review.
  const [lastActive, setLastActive] = useState<string | null>(null);
  useEffect(() => {
    if (active) setLastActive(active.sessionId);
    else if (active === null && lastActive) { setReviewing(lastActive); setLastActive(null); }
  }, [active, lastActive]);
  const finishOnboarding = () => { void chrome.storage.local.set({ onboarded: true }); setOnboarded(true); setShowingPrivacy(false); };
  // Read in the same render that ends the recording, so Home does not show for a moment before the review.
  const reviewId = active === null ? lastActive ?? reviewing : reviewing;
  const announcement = useRecordingAnnouncements(active);
  useViewFocus(onboarded === undefined || active === undefined ? null
    : !onboarded || showingPrivacy ? 'privacy'
      : active ? 'recording'
        : reviewId ? `review:${reviewId}` : 'home');

  if (onboarded === undefined || active === undefined) return <main className="app" aria-busy="true" />;
  const privacy = <Onboarding onDone={finishOnboarding} revisiting={onboarded} />;
  return (
    <main className="app">
      <header className="top">
        <h1><img className="logo" src="icons/icon-48.png" alt="" width={22} height={22} />BugReel</h1>
        {onboarded && !showingPrivacy && <button className="ghost sm" onClick={() => setShowingPrivacy(true)}><Icon name="shield" />Privacy &amp; permissions</button>}
      </header>
      {!onboarded ? privacy
        : active ? <RecordingView active={active} target={target} onStopped={id => setReviewing(id)} privacy={showingPrivacy ? privacy : null} onBack={() => setShowingPrivacy(false)} />
          : showingPrivacy ? privacy
            : reviewId ? <ReviewView sessionId={reviewId} onClose={() => { setReviewing(null); void refresh(); }} />
              : <Home target={target} onOpen={setReviewing} />}
      <p className="sr-only" aria-live="polite" data-testid="announcer">{announcement}</p>
    </main>
  );
}
