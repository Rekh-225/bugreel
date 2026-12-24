import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ActiveSummary, TabDescription } from '../shared/types';
import { formatElapsed, loadSessionData, recordedMs, request, type SessionData } from './data';
import { ConfirmButton, Icon, Notice, Section, actionIcon, plural, useScreenshotUrl } from './ui';

const VISIBLE_STEPS = 12;
export const PAUSE_UNCONFIRMED = "Waiting for the page to confirm the pause. Until it does, BugReel's script in the page may still read fields allowed for this session; BugReel discards anything it sends, so nothing from this time is stored.";
export const RESUME_UNCONFIRMED = 'Waiting for the page to confirm that capture resumed. Actions before it does may be missing.';

/** The active recording. While `privacy` is set, that view is shown below a compact status strip instead of the controls;
 *  this component stays mounted so the status and the live counts keep being announced. */
export function RecordingView({ active, target, onStopped, privacy, onBack }: { active: NonNullable<ActiveSummary>; target: TabDescription | null; onStopped: (id: string) => void; privacy: ReactNode; onBack: () => void }) {
  const [data, setData] = useState<SessionData | undefined>();
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const screenshotUrl = useScreenshotUrl(data?.screenshot);
  const feed = useRef<HTMLOListElement>(null);
  const captureButton = useRef<HTMLButtonElement>(null);
  /** Discarding removes the focused control with its section; focus then goes to the button that takes a new one. */
  const refocusCapture = useRef(false);
  useEffect(() => {
    if (!refocusCapture.current || screenshotUrl || busy) return;
    refocusCapture.current = false;
    captureButton.current?.focus();
  }, [screenshotUrl, busy]);

  useEffect(() => {
    let cancelled = false;
    const tick = () => { setNow(Date.now()); void loadSessionData(active.sessionId).then(next => { if (!cancelled) setData(next); }); };
    tick();
    const timer = setInterval(tick, 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active.sessionId, active.status, active.sourcePaused]);

  async function run(label: string, message: Parameters<typeof request>[0], after?: () => void) {
    setBusy(label);
    setError(null);
    try { await request(message); after?.(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'The request failed.'); } finally { setBusy(null); }
    void loadSessionData(active.sessionId).then(setData);
  }

  const paused = active.status === 'paused';
  const stopping = active.status === 'stopping';
  // The worker discards events as soon as Pause is pressed, but the page script only stops reading once it confirms.
  const pausing = paused && !active.sourcePaused;
  const resumeUnconfirmed = active.status === 'recording' && active.sourcePaused;
  const counts = data?.session.counts;
  const actions = data?.actions ?? [];
  const shown = actions.slice(-VISIBLE_STEPS);
  const state = stopping ? 'stopping' : paused ? 'paused' : 'recording';

  // Keep the newest step in view inside the feed (never scroll the panel away from the controls).
  useEffect(() => { if (feed.current) feed.current.scrollTop = feed.current.scrollHeight; }, [actions.length, privacy]);

  const stats = counts ? [
    { label: 'Steps', value: actions.length, icon: 'list' as const },
    { label: 'Console', value: counts.console, icon: 'terminal' as const, alert: counts.console > 0 },
    { label: 'Network', value: counts.network, icon: 'network' as const, alert: counts.network > 0 },
    ...(counts.unsupported > 0 ? [{ label: 'Not replayable', value: counts.unsupported, icon: 'alert' as const }] : []),
  ] : [];

  return (
    <div className="stack">
      <section className={`card live ${state}`} aria-labelledby="recording-status">
        <div className="live-head" data-testid="recording-indicator">
          <span className="pulse" aria-hidden="true" />
          <h2 id="recording-status" data-testid="recording-status" tabIndex={-1} data-view-heading="recording">{stopping ? 'Stopping…' : pausing ? 'Pausing…' : paused ? 'Paused' : 'Recording'}</h2>
          <span className="timer" aria-label="Elapsed time">{data && formatElapsed(recordedMs(data.session, now))}</span>
        </div>
        {privacy ? <div className="controls"><button className="wide" onClick={onBack}><Icon name="back" />Back to recording</button></div> : (
          <>
            <p className="url ellipsis" title={active.origin}>{active.origin}</p>
            {target && target.tabId !== active.tabId && <Notice>BugReel is recording a different tab. Switch to it to continue reproducing the bug.</Notice>}
            {pausing && <Notice tone="warn" testId="pause-unconfirmed">{PAUSE_UNCONFIRMED}</Notice>}
            {paused && !pausing && <Notice tone="warn">Paused: actions are not recorded. The exported test will show a gap here and must be completed by hand.</Notice>}
            {resumeUnconfirmed && <Notice testId="resume-unconfirmed">{RESUME_UNCONFIRMED}</Notice>}
            <p className="hint"><Icon name="info" size={14} />Reproduce the bug in the tab, then press Stop and review.</p>

            <div className="controls">
              {paused
                ? <button data-testid="resume" disabled={!!busy || stopping} onClick={() => run('resume', { type: 'resume' })}><Icon name="play" />Resume</button>
                : <button data-testid="pause" disabled={!!busy || stopping} onClick={() => run('pause', { type: 'pause' })}><Icon name="pause" />Pause</button>}
              <button ref={captureButton} data-testid="capture-screenshot" aria-describedby={data?.screenshot ? undefined : 'screenshot-hint'} disabled={!!busy || stopping} onClick={() => run('screenshot', { type: 'captureScreenshot' })}>
                <Icon name="camera" />{busy === 'screenshot' ? 'Capturing…' : data?.screenshot ? 'Replace screenshot' : 'Screenshot'}
              </button>
              {!data?.screenshot && <p className="hint" id="screenshot-hint"><Icon name="camera" size={14} />Take a screenshot before you stop. You cannot add one afterwards.</p>}
              <button className="danger wide" data-testid="stop" disabled={!!busy || stopping} onClick={() => run('stop', { type: 'stop' }, () => onStopped(active.sessionId))}>
                <Icon name="stop" />{stopping ? 'Stopping…' : 'Stop and review'}
              </button>
            </div>
            {error && <Notice tone="error" role="alert" testId="error">{error}</Notice>}
          </>
        )}
      </section>

      <p className="sr-only" aria-live="polite" data-testid="live-counts">{counts ? `${actions.length} steps · ${counts.console} console errors · ${counts.network} network errors · ${counts.unsupported} not replayable` : 'Waiting for the first event…'}</p>

      {privacy ?? (
        <>
          <Section id="captured" title="Captured so far">
            {counts ? (
              <ul className="stats" aria-hidden="true">
                {stats.map(stat => <li key={stat.label} className={stat.alert ? 'alert' : ''}><Icon name={stat.icon} size={14} /><strong>{stat.value}</strong><span>{stat.label}</span></li>)}
              </ul>
            ) : <p className="muted small" aria-hidden="true">Waiting for the first event…</p>}
            {actions.length > VISIBLE_STEPS && <p className="muted small">{plural(actions.length - VISIBLE_STEPS, 'earlier step')} not shown.</p>}
            {shown.length ? (
              <ol className="feed" data-testid="live-steps" ref={feed} start={actions.length - shown.length + 1}>
                {shown.map(action => <li key={action.id}><Icon name={actionIcon(action.type)} size={14} /><span>{action.label}</span></li>)}
              </ol>
            ) : <p className="muted small">Interact with the page; steps appear here as you go.</p>}
          </Section>

          {screenshotUrl && (
            <Section id="shot" title="Screenshot" aside={<ConfirmButton label="Discard screenshot" confirmLabel="Discard" testId="discard-screenshot" onConfirm={() => run('discard', { type: 'deleteScreenshot', sessionId: active.sessionId }, () => { refocusCapture.current = true; })} compact />}>
              <img className="shot thumb" src={screenshotUrl} alt="Captured screenshot of the recorded tab" data-testid="screenshot-preview" />
              <p className="hint"><Icon name="image" size={14} />Screenshot pixels are not redacted. You decide on the review screen whether to include it.</p>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
