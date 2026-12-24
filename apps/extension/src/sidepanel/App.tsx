import { useCallback, useEffect, useState } from 'react';
import type { ActiveSummary, TabDescription } from '../shared/types';
import { readActive, request } from './data';
import { Home } from './Home';
import { RecordingView } from './RecordingView';
import { ReviewView } from './ReviewView';
import { Icon, type IconName } from './ui';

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

const FLOW: { icon: IconName; title: string; text: string }[] = [
  { icon: 'record', title: 'Record', text: 'Reproduce the bug in one tab.' },
  { icon: 'list', title: 'Review', text: 'Check steps and evidence.' },
  { icon: 'download', title: 'Export', text: 'Report, JSON, and test draft.' },
];

function Onboarding({ onDone, revisiting }: { onDone: () => void; revisiting: boolean }) {
  return (
    <div className="onboarding stack" data-testid="onboarding">
      <section className="hero">
        <img className="hero-logo" src="icons/icon-128.png" alt="" width={48} height={48} />
        <h2 className="hero-title">Turn a bug into a report and a test draft</h2>
        <p className="muted">BugReel records one tab while you reproduce a bug, then helps you export a report, a JSON recording, and an editable Playwright draft.</p>
        <ol className="flow" aria-label="How it works">
          {FLOW.map((item, index) => (
            <li key={item.title}><span className="flow-icon"><Icon name={item.icon} size={18} /></span><strong>{index + 1}. {item.title}</strong><span>{item.text}</span></li>
          ))}
        </ol>
      </section>

      <section className="card" aria-labelledby="warning-heading">
        <header className="card-head"><h2 id="warning-heading"><Icon name="shield" />Why Chrome showed a strong warning</h2></header>
        <p>
          When you installed BugReel, Chrome warned that it can <strong>“Read and change all your data on all websites”</strong> and
          <strong> “Access the page debugger backend”</strong>. Both warnings come from the <code>debugger</code> permission, which
          BugReel needs to capture console errors, failed requests, and screenshots. It cannot be made optional.
        </p>
        <ul className="ticks">
          <li>BugReel attaches only to the tab you choose, only after you press <strong>Start recording</strong>, and detaches when you stop.</li>
          <li>While attached, Chrome shows a “BugReel started debugging this browser” banner. Pressing <strong>Cancel</strong> there ends the recording.</li>
          <li>Capture stops automatically if the tab navigates to a different site.</li>
        </ul>
      </section>

      <section className="card" aria-labelledby="data-heading">
        <header className="card-head"><h2 id="data-heading"><Icon name="lock" />Your data</h2></header>
        <ul className="ticks">
          <li>Everything stays in this browser profile. BugReel makes no network requests and has no account or telemetry. Local processing still handles your data: page interactions, URLs, console and network errors, and anything you choose to include.</li>
          <li>Typed text is <strong>not</strong> recorded unless you enable it for a session. Password fields are never recorded: their values are never read, and neither are fields that look sensitive (email, phone, payment, identifiers).</li>
          <li>Request and response bodies, cookies, headers, and page storage are not collected. Console and network evidence is limited to the recorded page's main frame. URLs and messages are redacted on a best-effort basis: tokens, emails, and long numbers are caught, but names and other personal text on the page are not reliably detected.</li>
          <li>Screenshots are taken only when you ask. They show everything on screen, including embedded frames and sensitive text, and their pixels are not redacted; you review each one before it can be exported.</li>
          <li>Deleting a session removes it from BugReel; files you already exported stay in your downloads folder.</li>
          <li>While recording, a small "BugReel recording" indicator is added to the page.</li>
        </ul>
      </section>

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
            : reviewing ? <ReviewView sessionId={reviewing} onClose={() => { setReviewing(null); void refresh(); }} />
              : <Home target={target} onOpen={setReviewing} />}
    </main>
  );
}
