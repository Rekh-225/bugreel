import { useCallback, useEffect, useState } from 'react';
import { MAX_SESSIONS } from '../shared/limits';
import type { TabDescription } from '../shared/types';
import { formatDuration, formatRelative, loadHistory, request, type HistoryEntry } from './data';
import { ConfirmButton, Icon, Notice, Section, StatusBadge, plural } from './ui';

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

export function Home({ target, onOpen }: { target: TabDescription | null; onOpen: (id: string) => void }) {
  const [recordValues, setRecordValues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [sessions, setSessions] = useState<HistoryEntry[] | null>(null);

  const load = useCallback(() => { loadHistory().then(setSessions, cause => setError(cause instanceof Error ? cause.message : 'Could not load sessions.')); }, []);
  useEffect(load, [load]);

  async function start() {
    if (!target) return;
    setStarting(true);
    setError(null);
    try { await request({ type: 'start', tabId: target.tabId, recordValues }); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Recording could not start.'); } finally { setStarting(false); }
  }

  async function remove(id: string) {
    setError(null);
    try { await request({ type: 'deleteSession', sessionId: id }); load(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not delete the session.'); }
  }

  const full = (sessions?.length ?? 0) >= MAX_SESSIONS;
  return (
    <div className="stack">
      <Section id="target" title="Record this tab">
        {target?.url ? (
          <div className="target" data-testid="target">
            <span className="target-icon"><Icon name="globe" size={18} /></span>
            <span className="target-text">
              <strong className="ellipsis" title={target.title || undefined}>{target.title || 'Untitled page'}</strong>
              <span className="url ellipsis" title={target.url}>{target.url}</span>
            </span>
          </div>
        ) : <p className="muted">No recordable tab selected. Switch to the tab with the bug.</p>}
        {target && !target.supported && <Notice tone="warn" testId="unsupported-reason">{target.reason}</Notice>}

        <label className="switch-row">
          <input type="checkbox" role="switch" className="switch" checked={recordValues} onChange={event => setRecordValues(event.target.checked)} data-testid="record-values" />
          <span>
            <span className="switch-title">Record typed text for this session</span>
            <small>Off by default. When on, text typed into ordinary fields is saved. Password fields are never recorded. The text in fields that look sensitive (email, phone, codes, payment, identifiers) is left out, based on how the page labels them. While this is off, values in page addresses are hidden too, except in addresses you open yourself.</small>
          </span>
        </label>

        <button className="primary lg block" data-testid="start" disabled={!target?.supported || starting || full} onClick={start}>
          <Icon name="record" />{starting ? 'Starting…' : 'Start recording'}
        </button>
        {full && <Notice tone="warn">BugReel keeps at most {MAX_SESSIONS} sessions. Delete old sessions to record a new one.</Notice>}
        {error && <Notice tone="error" role="alert" testId="error">{error}</Notice>}
        <p className="hint"><Icon name="info" size={14} />Reproduce the bug in the tab, then come back here to stop. Chrome shows a “started debugging this browser” banner while recording.</p>
      </Section>

      <Section id="history" title="Session history" aside={sessions?.length ? <span className="count">{sessions.length} / {MAX_SESSIONS}</span> : undefined}>
        {sessions === null ? <p className="muted">Loading…</p> : sessions.length === 0 ? (
          <div className="empty" data-testid="empty-history">
            <span className="empty-icon"><Icon name="bug" size={22} /></span>
            <strong>No sessions yet.</strong>
            <span className="muted small">Recorded sessions appear here, ready to review and export.</span>
          </div>
        ) : (
          <ul className="history" data-testid="history">
            {sessions.map(({ session, steps }) => {
              const errors = session.counts.console + session.counts.network;
              return (
                <li key={session.id} data-testid="history-item">
                  <button className="history-open" onClick={() => onOpen(session.id)} data-testid="open-session" aria-label={`Review the ${hostOf(session.startUrl)} session from ${formatRelative(session.startedAt)}`}>
                    <span className="history-main">
                      <span className="history-title"><strong className="ellipsis">{hostOf(session.startUrl)}</strong><StatusBadge status={session.status} /></span>
                      <span className="muted small">
                        {formatRelative(session.startedAt)}
                        {session.stoppedAt && ` · ${formatDuration(Date.parse(session.stoppedAt) - Date.parse(session.startedAt))}`}
                        {` · ${plural(steps, 'step')} · ${plural(errors, 'error')}`}
                      </span>
                    </span>
                    <span className="history-cta"><span className="cta-text">Review</span><Icon name="chevron" size={14} /></span>
                  </button>
                  <ConfirmButton label="Delete" confirmLabel="Delete" onConfirm={() => remove(session.id)} testId="delete-session" compact accessibleLabel={`Delete the ${hostOf(session.startUrl)} session from ${formatRelative(session.startedAt)}`} />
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
