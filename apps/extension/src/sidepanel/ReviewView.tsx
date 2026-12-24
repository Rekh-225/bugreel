import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConsoleItem, NetworkItem } from '../../../../packages/core/src/index';
import { putReview } from '../shared/db';
import type { ReviewRecord } from '../shared/types';
import { baseName, buildExport, copyText, download, formatDuration, formatElapsed, formatTime, loadSessionData, request, type SessionData } from './data';
import { ConfirmButton, Icon, Notice, Section, StatusBadge, actionIcon, plural, useScreenshotUrl, useToast, type IconName } from './ui';

type Evidence = (ConsoleItem | NetworkItem) & { label: string; detail: string; icon: IconName };

function describeEvidence(item: ConsoleItem | NetworkItem): Evidence {
  if (item.kind === 'http') return { ...item, icon: 'network', label: `${item.method} → HTTP ${item.status}${item.statusText ? ` ${item.statusText}` : ''}`, detail: item.url };
  if (item.kind === 'transport') return { ...item, icon: 'network', label: `${item.method} failed: ${item.error ?? 'network error'}`, detail: item.url };
  const consoleItem = item as ConsoleItem;
  return { ...item, icon: item.kind === 'exception' ? 'zap' : 'terminal', label: item.kind === 'exception' ? 'Uncaught exception' : consoleItem.consoleType === 'assert' ? 'Console assertion failure' : 'Console error', detail: consoleItem.message };
}

const pathOf = (url: string) => { try { return new URL(url).pathname; } catch { return url; } };

/** A factual one-line title derived from the selected failure signature (never claims a cause). */
export function titleFor(item: Evidence | undefined) {
  if (!item) return null;
  const text = item.kind === 'http' ? `${item.method} ${pathOf(item.url)} returns HTTP ${item.status}`
    : item.kind === 'transport' ? `${item.method} ${pathOf(item.url)} fails (${item.error ?? 'network error'})`
      : item.kind === 'exception' ? `Uncaught ${(item as ConsoleItem).message.split('\n')[0]}`
        : `Console ${(item as ConsoleItem).consoleType === 'assert' ? 'assertion' : 'error'}: ${(item as ConsoleItem).message.split('\n')[0]}`;
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

type ExportKind = 'markdown' | 'json' | 'playwright' | 'screenshot';

export function ReviewView({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [data, setData] = useState<SessionData | null | undefined>(undefined);
  const [review, setReview] = useState<ReviewRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [save, setSave] = useState<{ state: 'saved' | 'saving' } | { state: 'failed'; reason: string }>({ state: 'saved' });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The latest edit until storage confirms it. */
  const unsaved = useRef<ReviewRecord | null>(null);
  const screenshotUrl = useScreenshotUrl(data?.screenshot);
  const toast = useToast();

  const reload = () => loadSessionData(sessionId).then(next => { setData(next ?? null); if (next) setReview(current => current ?? next.review); });
  useEffect(() => { void reload(); }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // A session that is still finishing (for example right after an interruption) is refreshed until it settles.
  const settling = data?.session.status === 'recording' || data?.session.status === 'paused';
  useEffect(() => {
    if (!settling) return;
    const timer = setInterval(() => { void reload(); }, 500);
    return () => clearInterval(timer);
  }, [settling]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Saves the review and shows the outcome. Never rejects: export continues from what is on screen. */
  async function store(next: ReviewRecord) {
    clearTimeout(saveTimer.current);
    let reason: string | null = null;
    try { if (!await putReview(next)) reason = 'this session was deleted.'; } catch (cause) { reason = cause instanceof Error ? cause.message : 'the browser could not store it.'; }
    if (unsaved.current && unsaved.current !== next) return reason === null; // a newer edit reports its own outcome
    if (reason === null) unsaved.current = null;
    setSave(reason === null ? { state: 'saved' } : { state: 'failed', reason });
    return reason === null;
  }

  // An edit still waiting for its timer is saved when the view goes away or the panel is hidden or closed. A document
  // that is going away may not live long enough to finish a transaction, so the worker gets the same record as well.
  useEffect(() => {
    const flush = () => { if (unsaved.current) void store(unsaved.current); };
    const handOver = () => {
      if (unsaved.current) void request({ type: 'saveReview', review: unsaved.current }).catch(() => undefined);
      flush();
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') handOver(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', handOver);
    return () => { document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('pagehide', handOver); flush(); };
  }, []);

  function update(patch: Partial<ReviewRecord>) {
    if (!review) return;
    const next = { ...review, ...patch, updatedAt: new Date().toISOString() };
    setReview(next);
    // Chrome drops a message from a closing document if the worker still has to start, so wake it when an edit begins.
    if (save.state !== 'saving') void request({ type: 'getActive' }).catch(() => undefined);
    setSave({ state: 'saving' });
    unsaved.current = next;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void store(next); }, 300);
  }

  const current = useMemo(() => data && review ? { ...data, review } : null, [data, review]);
  const bundle = useMemo(() => {
    if (!current) return null;
    try { return { value: buildExport(current), error: null }; } catch (cause) { return { value: null, error: cause instanceof Error ? cause.message : 'Export failed.' }; }
  }, [current]);

  if (data === undefined || (data && !review)) return <p className="muted" aria-busy="true">Loading…</p>;
  if (data === null || !review || !current) return <section className="card"><p>This session no longer exists.</p><button onClick={onClose}><Icon name="back" />Back</button></section>;

  const { session } = data;
  const evidence = [...data.network, ...data.console].sort((a, b) => a.elapsedMs - b.elapsedMs).map(describeEvidence);
  const excludedActions = new Set(review.excludedActionIds);
  const excludedEvidence = new Set(review.excludedEvidenceIds);
  const toggle = (list: string[], id: string, include: boolean) => include ? list.filter(item => item !== id) : [...new Set([...list, id])];
  const name = baseName(session);
  const includedSteps = data.actions.filter(action => !excludedActions.has(action.id)).length;
  const includedEvidence = evidence.filter(item => !excludedEvidence.has(item.id)).length;
  const host = new URL(session.startUrl).host;
  const suggestedTitle = titleFor(evidence.find(item => item.id === review.failureEvidenceId));

  const timeline = [
    ...data.actions.map(action => ({ at: action.elapsedMs, kind: 'action' as const, action })),
    ...session.gaps.map((gap, index) => ({ at: gap.startElapsedMs, kind: 'gap' as const, text: `Recording gap ${index + 1}: paused${gap.endElapsedMs !== null ? ` for ${formatElapsed(gap.endElapsedMs - gap.startElapsedMs)}` : ''}. Actions during the pause were not captured.` })),
    ...data.unsupported.map(step => ({ at: step.elapsedMs, kind: 'unsupported' as const, text: step.description })),
  ].sort((a, b) => a.at - b.at || (a.kind === 'action' ? 1 : -1));
  let stepNumber = 0;

  async function flushReview() {
    if (review) await store(unsaved.current ?? review);
  }

  /** Leaves the review. A failure that is not on screen yet keeps it open once, so an edit is never lost unseen. */
  async function leave() {
    if (save.state === 'failed' || !unsaved.current || await store(unsaved.current)) onClose();
  }

  const FILES: Record<ExportKind, string> = { markdown: `${name}-report.md`, json: `${name}.recording.json`, playwright: `${name}.spec.ts`, screenshot: bundle?.value?.screenshotName ?? `${name}-screenshot.png` };

  async function exportFile(kind: ExportKind) {
    setError(null);
    try {
      await flushReview();
      const value = buildExport(current!);
      if (kind === 'markdown') download(FILES.markdown, value.markdown, 'text/markdown');
      else if (kind === 'json') download(FILES.json, value.json, 'application/json');
      else if (kind === 'playwright') download(FILES.playwright, value.playwright, 'text/plain');
      else if (value.screenshotName && data!.screenshot) download(value.screenshotName, data!.screenshot.blob);
      toast.show(`Downloaded ${FILES[kind]}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Export failed.'); }
  }

  async function copy(kind: 'markdown' | 'playwright') {
    setError(null);
    try {
      await flushReview();
      const value = buildExport(current!);
      await copyText(kind === 'markdown' ? value.markdown : value.playwright);
      toast.show(kind === 'markdown' ? 'Report copied as Markdown' : 'Playwright draft copied');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Copy failed.'); }
  }

  async function discardScreenshot() {
    try { await request({ type: 'deleteScreenshot', sessionId }); setReview(value => value && { ...value, includeScreenshot: false }); await reload(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not discard the screenshot.'); }
  }

  async function remove() {
    try { await request({ type: 'deleteSession', sessionId }); onClose(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not delete the session.'); }
  }

  const playwright = bundle?.value?.recording.playwright;
  const formats: { kind: ExportKind; icon: IconName; title: string; text: string; testId: string; disabled: boolean }[] = [
    { kind: 'markdown', icon: 'file', title: 'Markdown report', text: 'For an issue tracker or a pull request.', testId: 'export-markdown', disabled: !bundle?.value },
    { kind: 'playwright', icon: 'code', title: 'Playwright draft', text: 'Editable test; review before running.', testId: 'export-playwright', disabled: !bundle?.value },
    { kind: 'json', icon: 'braces', title: 'JSON recording', text: 'Complete, versioned data (schema v1).', testId: 'export-json', disabled: !bundle?.value },
    { kind: 'screenshot', icon: 'image', title: 'Screenshot', text: bundle?.value?.screenshotName ? 'PNG, as captured.' : 'Capture and include one first.', testId: 'export-screenshot', disabled: !bundle?.value?.screenshotName },
  ];

  return (
    <div className="stack review-page">
      <button className="ghost sm back" onClick={() => { void leave(); }} data-testid="back"><Icon name="back" />Session history</button>

      <section className="card summary" aria-labelledby="review-heading">
        <header className="card-head">
          <h2 id="review-heading">Review recording <StatusBadge status={session.status} /></h2>
        </header>
        <p className="url ellipsis" title={session.startUrl}>{session.startUrl}</p>
        <p className="muted small">
          {formatTime(session.startedAt)}
          {session.stoppedAt && ` · ${formatDuration(Date.parse(session.stoppedAt) - Date.parse(session.startedAt))}`}
          {` · typed text ${session.recordValues ? 'recorded (non-sensitive fields)' : 'not recorded'}`}
        </p>
        <ul className="chips" aria-label="Summary">
          <li><Icon name="list" size={13} />{plural(includedSteps, 'step')}</li>
          <li className={evidence.length ? 'alert' : ''}><Icon name="alert" size={13} />{plural(evidence.length, 'error')}</li>
          <li><Icon name="image" size={13} />{data.screenshot ? 'Screenshot' : 'No screenshot'}</li>
        </ul>
        {session.interruption && <Notice tone="warn" testId="interruption">{session.interruption.message}</Notice>}
        {session.notes.map(note => <Notice key={note}>{note}</Notice>)}
        {session.counts.dropped > 0 && <Notice>{session.counts.dropped} additional events were not stored because a collection limit was reached.</Notice>}
        {(session.counts.outOfScope ?? 0) > 0 && <Notice testId="out-of-scope">{session.counts.outOfScope} console, exception, or network events came from embedded frames in the same process or could not be attributed to the recorded page, so they were not stored. BugReel records the main frame only; frames Chrome runs in a separate process are not observed or counted.</Notice>}
      </section>

      <Section id="describe" step={1} title="Describe the bug">
        <label className="field">Title<input data-testid="title" value={review.title} maxLength={200} placeholder={`Bug report for ${host}`} onChange={event => update({ title: event.target.value })} /></label>
        {!review.title.trim() && suggestedTitle && (
          <button className="suggestion" data-testid="title-suggestion" onClick={() => update({ title: suggestedTitle })}>
            <Icon name="zap" size={13} /><span className="ellipsis">Use “{suggestedTitle}”</span>
          </button>
        )}
        <label className="field">Expected behaviour<textarea data-testid="expected" value={review.expected} maxLength={5000} rows={2} placeholder="What should have happened?" onChange={event => update({ expected: event.target.value })} /></label>
        <label className="field">Actual behaviour<textarea data-testid="actual" value={review.actual} maxLength={5000} rows={2} placeholder="What happened instead?" onChange={event => update({ actual: event.target.value })} /></label>
        <label className="field"><span>Notes <span className="optional">(optional)</span></span><textarea data-testid="notes" value={review.notes} maxLength={5000} rows={2} placeholder="Environment, frequency, workarounds…" onChange={event => update({ notes: event.target.value })} /></label>
      </Section>

      <Section id="steps" step={2} title="Steps" aside={<span className="count">{includedSteps} of {data.actions.length} included</span>}>
        <p className="muted small">Uncheck steps that are not part of the reproduction.</p>
        <ol className="timeline" data-testid="steps">
          {timeline.map(item => {
            if (item.kind !== 'action') return (
              <li key={`${item.kind}-${item.at}-${item.text}`} className={`marker ${item.kind}`} data-testid={item.kind}>
                <Icon name={item.kind === 'gap' ? 'pause' : 'alert'} size={14} /><span>{item.kind === 'gap' ? '' : 'Not replayable: '}{item.text}</span>
              </li>
            );
            const included = !excludedActions.has(item.action.id);
            stepNumber++;
            return (
              <li key={item.action.id} data-testid="step" className={included ? '' : 'excluded'}>
                <label className="step-row">
                  <input type="checkbox" checked={included} onChange={event => update({ excludedActionIds: toggle(review.excludedActionIds, item.action.id, event.target.checked) })} />
                  <span className="step-no" aria-hidden="true">{stepNumber}</span>
                  <Icon name={actionIcon(item.action.type)} size={14} className="step-icon" />
                  <span className="step-text">{item.action.label}{item.action.selector?.confidence === 'fallback' && <span className="tag warn">Low-confidence selector</span>}</span>
                  <span className="step-time">+{formatElapsed(item.action.elapsedMs)}</span>
                </label>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section id="evidence" step={3} title="Evidence" aside={evidence.length ? <span className="count">{includedEvidence} of {evidence.length} included</span> : undefined}>
        {evidence.length === 0 ? (
          <div className="empty" data-testid="no-evidence">
            <span className="empty-icon"><Icon name="check" size={20} /></span>
            <span className="muted small">No console or network errors were captured. You can still report a visual or behavioural bug.</span>
          </div>
        ) : (
          <>
            <p className="muted small">Uncheck items to leave them out of the export. Optionally mark one item as the failure signature; the Playwright draft will assert that it occurs.</p>
            <ul className="evidence" data-testid="evidence">
              {evidence.map(item => {
                const included = !excludedEvidence.has(item.id);
                const signature = review.failureEvidenceId === item.id;
                return (
                  <li key={item.id} data-testid="evidence-item" className={`${included ? '' : 'excluded'} ${signature ? 'signature' : ''}`}>
                    <div className="evidence-head">
                      <span className={`kind ${item.kind}`}><Icon name={item.icon} size={14} /></span>
                      <strong className="evidence-label">{item.label}</strong>
                      {!included && <span className="badge">Not included</span>}
                      <span className="step-time">+{formatElapsed(item.elapsedMs)}</span>
                    </div>
                    <code className="detail">{item.detail}</code>
                    <div className="evidence-actions">
                      <label className="inline-check">
                        <input type="checkbox" checked={included} data-testid="include-evidence" aria-label={`Include in export: ${item.label}`}
                          onChange={event => update({ excludedEvidenceIds: toggle(review.excludedEvidenceIds, item.id, event.target.checked), ...(event.target.checked || review.failureEvidenceId !== item.id ? {} : { failureEvidenceId: null }) })} />
                        Include
                      </label>
                      <label className={`pill-radio ${signature ? 'on' : ''}`}>
                        <input type="radio" name="signature" checked={signature} data-testid="signature" aria-label={`Failure signature: ${item.label}`}
                          onChange={() => update({ failureEvidenceId: item.id, excludedEvidenceIds: review.excludedEvidenceIds.filter(id => id !== item.id) })} />
                        <Icon name="zap" size={12} />Failure signature
                      </label>
                    </div>
                  </li>
                );
              })}
            </ul>
            <label className="inline-check none"><input type="radio" name="signature" checked={review.failureEvidenceId === null} onChange={() => update({ failureEvidenceId: null })} data-testid="no-signature" />No failure signature (visual or behavioural bug)</label>
          </>
        )}
      </Section>

      <Section id="screenshot" step={4} title="Screenshot">
        {screenshotUrl ? (
          <>
            <img className="shot" src={screenshotUrl} alt="Captured screenshot of the recorded tab" data-testid="screenshot-preview" />
            <Notice tone="warn">Text filtering does not apply to images. Check the screenshot for personal or confidential information before including it.</Notice>
            <div className="row between">
              <label className="switch-row compact"><input type="checkbox" role="switch" className="switch" data-testid="include-screenshot" checked={review.includeScreenshot} onChange={event => update({ includeScreenshot: event.target.checked })} /><span className="switch-title">Include screenshot in export</span></label>
              <ConfirmButton label="Discard screenshot" confirmLabel="Confirm discard" onConfirm={discardScreenshot} testId="discard-screenshot" />
            </div>
          </>
        ) : <p className="muted small" data-testid="no-screenshot">No screenshot. Screenshots can only be captured while recording.</p>}
      </Section>

      <Section id="export" step={5} title="Export">
        {bundle?.error && <Notice tone="error" role="alert">{bundle.error}</Notice>}
        {playwright && (
          <div className={`draft-status ${playwright.status}`} data-testid="draft-status">
            <p><strong>Playwright draft: {playwright.status === 'draft' ? 'unverified draft' : 'incomplete, unverified draft'}.</strong> BugReel does not run exported tests and does not confirm that the bug reproduces.</p>
            <details className="notes-toggle" open={playwright.status === 'incomplete'}>
              <summary>Before you run it ({plural(playwright.notes.length, 'note')})</summary>
              <ul className="small notes">{playwright.notes.map(note => <li key={note}>{note}</li>)}</ul>
            </details>
          </div>
        )}
        <div className="formats">
          {formats.map(format => (
            <button key={format.kind} className="format" data-testid={format.testId} onClick={() => exportFile(format.kind)} disabled={format.disabled}>
              <span className="format-icon"><Icon name={format.icon} size={18} /></span>
              <span className="format-text"><strong>{format.title}</strong><span className="muted small">{format.text}</span><span className="file ellipsis">{FILES[format.kind]}</span></span>
              <Icon name="download" className="format-go" />
            </button>
          ))}
        </div>
        <div className="row">
          <button className="ghost sm" data-testid="copy-markdown" disabled={!bundle?.value} onClick={() => copy('markdown')}><Icon name="copy" />Copy report as Markdown</button>
          <button className="ghost sm" data-testid="copy-playwright" disabled={!bundle?.value} onClick={() => copy('playwright')}><Icon name="copy" />Copy Playwright draft</button>
        </div>
        {bundle?.value && (
          <details className="preview">
            <summary>Preview Playwright draft</summary>
            <pre className="code" data-testid="playwright-preview">{bundle.value.playwright}</pre>
          </details>
        )}
        {error && <Notice tone="error" role="alert" testId="error">{error}</Notice>}
      </Section>

      <section className="card quiet">
        <div className="row between">
          <span className="muted small">Deleting removes this session from BugReel only. Files you already exported stay in your downloads folder.</span>
          <ConfirmButton label="Delete session" confirmLabel="Confirm: delete steps, evidence, and screenshot" onConfirm={remove} testId="delete-session" />
        </div>
      </section>

      <div className="review-bar" role="region" aria-label="Review status">
        {save.state === 'failed'
          ? <span className="save-state failed" role="alert"><Icon name="alert" size={14} /><span>Not saved: {save.reason}</span></span>
          : <span className={`save-state ${save.state}`} aria-live="polite"><Icon name={save.state === 'saved' ? 'check' : 'reload'} size={14} />{save.state === 'saved' ? 'Saved locally.' : 'Saving…'}</span>}
        <button className="primary sm" onClick={() => document.getElementById('export')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })}><Icon name="download" />Export</button>
      </div>
      {toast.view}
    </div>
  );
}
