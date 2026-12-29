import type { RecordedEvent, Session } from '../session';
import { plain } from '../../../packages/core/src/source';

export type CapturePayload = Omit<RecordedEvent, 'id' | 'sequence' | 'elapsedMs' | 'type'> & { type: RecordedEvent['type'] | 'missed'; description?: string };

const FOCUS_ONLY = ['textarea', 'select'];
const CLICKED_INPUTS = ['checkbox', 'radio', 'submit', 'button', 'reset', 'image'];

/**
 * Describes a captured interaction that cannot become a replayable step, or returns undefined when nothing is lost.
 * `normalizeEvents` skips events without a selector, so each of those must be described here.
 */
export function missedInteraction(payload: CapturePayload): string | undefined {
  if (payload.type === 'missed') return plain(payload.description || 'An interaction', 160);
  if (payload.selector || payload.type === 'navigation') return undefined;
  const element = payload.element;
  const inputType = (element?.inputType || 'text').toLowerCase();
  // Clicking a text field or an open dropdown only focuses it; the edit itself arrives as its own event.
  if (payload.type === 'click' && (FOCUS_ONLY.includes(element?.tag || '') || (element?.tag === 'input' && !CLICKED_INPUTS.includes(inputType)))) return undefined;
  if (payload.type === 'submit' && payload.viaClick) return undefined;
  const verb = { click: 'Click', input: 'Typing', change: 'Typing', select: 'Selection', submit: 'Form submission' }[payload.type];
  const name = plain(element?.text || element?.ariaLabel || element?.placeholder || element?.name || element?.tag || 'an element', 60);
  return `${verb} on "${name}" (no reliable way to find it again)`;
}

/** Missed steps that could explain why a replay did not show the failure. Later ones cannot have caused it. */
export function relevantMissedSteps(session: Pick<Session, 'target' | 'failure' | 'networkErrors' | 'missedSteps'>) {
  const missed = session.missedSteps ?? [];
  const failedAt = session.target === 'local' ? session.networkErrors.find(item => item.id === session.failure?.networkId)?.elapsedMs : undefined;
  return failedAt === undefined ? missed : missed.filter(step => step.elapsedMs <= failedAt);
}
