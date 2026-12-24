import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ScreenshotRecord, SessionStatus } from '../shared/types';

const STATUS_TEXT: Record<SessionStatus, string> = { recording: 'Recording', paused: 'Paused', completed: 'Completed', interrupted: 'Interrupted' };

export function StatusBadge({ status }: { status: SessionStatus }) {
  return <span className={`badge ${status}`} data-testid="status-badge">{STATUS_TEXT[status]}</span>;
}

// Icons are 24x24 stroke paths (Lucide-style geometry, drawn here so nothing is loaded at runtime).
const PATHS = {
  record: <circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />,
  pause: <><rect x="7" y="5" width="3.5" height="14" rx="1" /><rect x="13.5" y="5" width="3.5" height="14" rx="1" /></>,
  play: <path d="M8 5.5v13l10-6.5z" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
  camera: <><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" /><circle cx="12" cy="13.5" r="3.5" /></>,
  download: <><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  trash: <><path d="M4 7h16" /><path d="M9 7V4.5h6V7" /><path d="M6.5 7l1 13h9l1-13" /></>,
  back: <path d="m14.5 6-6 6 6 6" />,
  alert: <><path d="M12 3.5 2.5 20h19z" /><path d="M12 10v4.5" /><path d="M12 17.5h.01" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5" /><path d="M12 7.5h.01" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  shield: <><path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.2 7.5 9.5 4.3-1.3 7.5-5 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  bug: <><rect x="7" y="7" width="10" height="13" rx="5" /><path d="M12 11v9M7 13H3.5M20.5 13H17M7 17.5l-3 2M17 17.5l3 2M7.5 9 4.5 7M16.5 9l3-2M9.5 7.5 8 4.5M14.5 7.5 16 4.5" /></>,
  network: <><path d="M4 7h11" /><path d="m12 4 3 3-3 3" /><path d="M20 17H9" /><path d="m12 14-3 3 3 3" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="m7 9.5 3 2.5-3 2.5" /><path d="M12.5 15h4.5" /></>,
  zap: <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />,
  click: <><path d="m9 9 10.5 4-4.5 1.5L13.5 19z" /><path d="M5 3.5v3M2.5 6h3M7.5 3.5l-1.7 1.7" /></>,
  type: <><rect x="2.5" y="6.5" width="19" height="11" rx="2" /><path d="M7 10.5h.01M11 10.5h.01M15 10.5h.01M7.5 14h9" /></>,
  navigate: <><path d="M5 12h13" /><path d="m13 7 5 5-5 5" /></>,
  reload: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4.5v4h-4" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  code: <><path d="m8.5 8-4 4 4 4" /><path d="m15.5 8 4 4-4 4" /></>,
  braces: <><path d="M8 4C6 4 6 5.5 6 7v2c0 1.5-1 3-2.5 3C5 12 6 13.5 6 15v2c0 1.5 0 3 2 3" /><path d="M16 4c2 0 2 1.5 2 3v2c0 1.5 1 3 2.5 3-1.5 0-2.5 1.5-2.5 3v2c0 1.5 0 3-2 3" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m4 17.5 5-4.5 4 3.5 3-2.5 4 3.5" /></>,
  gap: <><path d="M4 12h3M10.5 12h3M17 12h3" /></>,
  chevron: <path d="m9 6 6 6-6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  x: <path d="M6 6 18 18M18 6 6 18" />,
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

/** Two-step button for destructive actions: the first press arms it, Escape, blur, or 4 s disarm it. */
export function ConfirmButton({ label, confirmLabel, onConfirm, testId, compact = false, accessibleLabel }: { label: string; confirmLabel: string; onConfirm: () => void; testId: string; compact?: boolean; accessibleLabel?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  const disarm = { onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Escape') setArmed(false); }, onBlur: () => setArmed(false) };
  return armed
    ? <button className={`danger ${compact ? 'sm' : ''}`} data-testid={`${testId}-confirm`} onClick={() => { setArmed(false); onConfirm(); }} aria-label={accessibleLabel ? `Confirm: ${accessibleLabel}` : undefined} {...disarm}><Icon name="trash" />{confirmLabel}</button>
    : <button className={`ghost ${compact ? 'sm' : ''}`} data-testid={testId} onClick={() => setArmed(true)} aria-label={accessibleLabel ?? (compact ? label : undefined)} title={compact ? label : undefined}><Icon name="trash" />{!compact && label}</button>;
}

/** With `focusHeading`, script can move focus to the heading. `viewHeading` names the view this heading stands for. */
export function Section({ title, step, aside, children, id, className, focusHeading, viewHeading }: { title: ReactNode; step?: number; aside?: ReactNode; children: ReactNode; id?: string; className?: string; focusHeading?: boolean; viewHeading?: string }) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section className={`card ${className ?? ''}`} aria-labelledby={headingId} id={id}>
      <header className="card-head">
        <h2 id={headingId} tabIndex={focusHeading ? -1 : undefined} data-view-heading={viewHeading}>{step !== undefined && <span className="step-no" aria-hidden="true">{step}</span>}{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Notice({ tone = 'info', children, testId, role }: { tone?: 'info' | 'warn' | 'error' | 'success'; children: ReactNode; testId?: string; role?: 'alert' | 'status' }) {
  const icon: IconName = tone === 'error' || tone === 'warn' ? 'alert' : tone === 'success' ? 'check' : 'info';
  return <div className={`notice ${tone}`} data-testid={testId} role={role}><Icon name={icon} className="notice-icon" /><div>{children}</div></div>;
}

/** Object URL for a stored screenshot, revoked when no longer shown. Every database read returns a new Blob object for
 *  the same screenshot, so the URL is tied to the capture instead of the Blob. */
export function useScreenshotUrl(shot: ScreenshotRecord | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!shot) { setUrl(null); return; }
    const next = URL.createObjectURL(shot.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [shot?.sessionId, shot?.capturedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return url;
}

/** A short-lived status message ("Downloaded …"), announced politely to screen readers. */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);
  const view = <div className="toast-region" aria-live="polite">{toast && <div className="toast" key={toast.id}><Icon name="check" />{toast.text}</div>}</div>;
  return { show: (text: string) => setToast({ text, id: Date.now() }), view };
}

const ACTION_ICONS: Record<string, IconName> = { goto: 'globe', waitForURL: 'navigate', reload: 'reload', click: 'click', fill: 'type', select: 'list', press: 'navigate' };
export const actionIcon = (type: string): IconName => ACTION_ICONS[type] ?? 'click';

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
