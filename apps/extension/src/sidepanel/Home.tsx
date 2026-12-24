import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_SESSIONS } from '../shared/limits';
import type { TabDescription } from '../shared/types';
import { formatDuration, formatRelative, loadHistory, request, seenSessions, type HistoryEntry } from './data';
import { ConfirmButton, Icon, Notice, Section, StatusBadge, plural } from './ui';

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
const isWeb = (url: string) => /^https?:/i.test(url);

/** Why the tab cannot be recorded. Pages Chrome closes to extensions get a plain first line. */
function Unsupported({ reason }: { reason: string }) {
  if (!reason.startsWith('Chrome does not allow')) return <Notice tone="warn" testId="unsupported-reason">{reason}</Notice>;
  return (
    <Notice tone="warn" testId="unsupported-reason">
      <strong className="notice-title">This page cannot be recorded</strong>
      {reason.replace(/ \([^)]*\)\.$/, '.').replace('about:// pages', 'about: pages')}
    </Notice>
  );
}

export function Home({ target, onOpen }: { target: TabDescription | null; onOpen: (id: string) => void }) {
  const [recordValues, setRecordValues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [sessions, setSessions] = useState<HistoryEntry[] | null>(null);

  /** Where focus goes once a deleted row is gone: the row that took its place, or the list's heading. */
  const focusRow = useRef<number | null>(null);

  const load = useCallback(() => { loadHistory().then(setSessions, cause => setError(cause instanceof Error ? cause.message : 'Could not load sessions.')); }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (focusRow.current === null || !sessions) return;
    const rows = document.querySelectorAll<HTMLElement>('[data-testid="open-session"]');
    (rows[Math.min(focusRow.current, rows.length - 1)] ?? document.getElementById('history-heading'))?.focus();
    focusRow.current = null;
  }, [sessions]);

  async function start() {
    if (!target) return;
    setStarting(true);
    setError(null);
    try { await request({ type: 'start', tabId: target.tabId, recordValues }); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Recording could not start.'); } finally { setStarting(false); }
  }

  async function remove(id: string) {
    setError(null);
    const index = sessions?.findIndex(entry => entry.session.id === id) ?? 0;
    try { await request({ type: 'deleteSession', sessionId: id }); focusRow.current = index; load(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not delete the session.'); }
  }

  const full = (sessions?.length ?? 0) >= MAX_SESSIONS;
  // The newest session only. One the reviewer has opened here, or saved a title for, is not news.
  const latest = sessions?.[0];
  const interrupted = latest?.session.status === 'interrupted' && !latest.title && !seenSessions.has(latest.session.id) ? latest.session : null;
  return (
    <div className="stack">
      {interrupted && (
        <Notice tone="warn" testId="interrupted-notice">
          <strong className="notice-title">Your last recording was interrupted</strong>
          {interrupted.interruption?.message}
          <button className="sm" data-testid="open-interrupted" onClick={() => onOpen(interrupted.id)}>Open that session</button>
        </Notice>
      )}
      <Section id="target" title="Record this tab" focusHeading viewHeading="home">
        {target?.url ? (
          <div className="target" data-testid="target">
            <span className="target-icon"><Icon name="globe" size={18} /></span>
            <span className="target-text">
              <strong className="ellipsis" title={target.title || undefined}>{target.title || 'Untitled page'}</strong>
              {isWeb(target.url) && <span className="url ellipsis" title={target.url}>{target.url}</span>}
            </span>
          </div>
        ) : <p className="muted">No recordable tab selected. Switch to the tab with the bug.</p>}
        {target && !target.supported && <Unsupported reason={target.reason ?? 'BugReel cannot record this tab.'} />}

        <label className="switch-row">
          <input type="checkbox" role="switch" className="switch" aria-labelledby="record-values-title" aria-describedby="record-values-help" checked={recordValues} onChange={event => setRecordValues(event.target.checked)} data-testid="record-values" />
          <span>
            <span className="switch-title" id="record-values-title">Record typed text for this session</span>
            <small id="record-values-help">Off by default. When on, typed text is saved, except password fields (never recorded) and fields the page labels as sensitive: email, phone, codes, payment, identifiers. While off, values in page addresses are hidden too, except in addresses you open yourself.</small>
          </span>
        </label>

        <button className="primary lg block" data-testid="start" disabled={!target?.supported || starting || full} onClick={start}>
          <Icon name="record" />{starting ? 'Starting…' : 'Start recording'}
        </button>
        {full && <Notice tone="warn">BugReel keeps at most {MAX_SESSIONS} sessions. Delete old sessions to record a new one.</Notice>}
        {error && <Notice tone="error" role="alert" testId="error">{error}</Notice>}
        <p className="hint"><Icon name="info" size={14} />Reproduce the bug in the tab, then come back here to stop. Chrome shows a “started debugging this browser” banner while recording.</p>
      </Section>

      <Section id="history" title="Session history" focusHeading aside={sessions?.length ? <span className="count">{sessions.length} / {MAX_SESSIONS}</span> : undefined}>
        {sessions === null ? <p className="muted">Loading…</p> : sessions.length === 0 ? (
          <div className="empty" data-testid="empty-history">
            <span className="empty-icon"><Icon name="bug" size={22} /></span>
            <strong>No sessions yet.</strong>
            <span className="muted small">Recorded sessions appear here, ready to review and export.</span>
          </div>
        ) : (
          <ul className="history" data-testid="history">
            {sessions.map(({ session, steps, title }) => {
              const errors = session.counts.console + session.counts.network;
              const host = hostOf(session.startUrl);
              const when = formatRelative(session.startedAt);
              return (
                <li key={session.id} data-testid="history-item">
                  <button className="history-open" onClick={() => onOpen(session.id)} data-testid="open-session">
                    <span className="history-main">
                      <strong className="history-title" title={title || host}>{title || host}</strong>
                      <span className="muted small history-meta">
                        {title && `${host} · `}
                        {when}
                        {session.stoppedAt && ` · ${formatDuration(Date.parse(session.stoppedAt) - Date.parse(session.startedAt))}`}
                        {' · '}<span className="nowrap">{plural(steps, 'step')}</span>{' · '}<span className="nowrap">{plural(errors, 'error')}</span>
                        {' '}<StatusBadge status={session.status} />
                      </span>
                    </span>
                    <span className="history-cta"><span className="cta-text">Review</span><Icon name="chevron" size={14} /></span>
                  </button>
                  <ConfirmButton label="Delete" confirmLabel="Delete" onConfirm={() => remove(session.id)} testId="delete-session" compact accessibleLabel={title ? `Delete “${title}” from ${when}` : `Delete the ${host} session from ${when}`} />
                </li>
              );
            })}
          </ul>
        )}
        <p className="hint"><Icon name="lock" size={14} /><span>Sessions are stored only in this Chrome profile (up to {MAX_SESSIONS}). Deleting a session removes its steps, evidence, and screenshot from BugReel. <span data-testid="downloads-note">Files you already exported stay in your downloads folder.</span></span></p>
      </Section>
    </div>
  );
}
