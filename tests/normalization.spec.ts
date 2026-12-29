import { test, expect } from '@playwright/test';
import { missedInteraction } from '../src/lib/recorder/missed';
import { normalizeEvents } from '../src/lib/recorder/normalize';
import type { RecordedEvent } from '../src/lib/session';

const selector = { kind: 'testId' as const, value: 'discount-code', confidence: 'stable' as const };
const event = (type: RecordedEvent['type'], overrides: Partial<RecordedEvent> = {}): RecordedEvent => ({ id: crypto.randomUUID(), sequence: 0, type, timestamp: new Date().toISOString(), elapsedMs: 0, url: 'http://127.0.0.1:3000/demo-store', selector, element: { tag: 'input', name: 'discount' }, ...overrides });

test('typing and change become one fill and submission is not doubled', () => {
  const actions = normalizeEvents([
    event('navigation', { selector: undefined }), event('click'), event('input', { value: 'S' }), event('input', { value: 'SAVE' }), event('input', { value: 'SAVE20' }), event('change', { value: 'SAVE20' }),
    event('click', { selector: { ...selector, value: 'apply-discount' }, element: { tag: 'button', text: 'Apply Discount' } }), event('submit', { viaClick: true }),
  ]);
  expect(actions.map(action => action.type)).toEqual(['goto', 'fill', 'click']);
  expect(actions[1].value).toBe('SAVE20');
});

test('keyboard submission and action-induced navigation are preserved', () => {
  const actions = normalizeEvents([event('submit', { viaClick: false }), event('navigation', { causedByAction: true })]);
  expect(actions.map(action => action.type)).toEqual(['press', 'waitForURL']);
});

test('separate edits are not collapsed across another action', () => {
  const actions = normalizeEvents([event('input', { value: 'A' }), event('click', { element: { tag: 'button' } }), event('input', { value: 'B' })]);
  expect(actions.map(action => action.type)).toEqual(['fill', 'click', 'fill']);
});

test('dropdowns, checkboxes, and radio buttons become steps in order', () => {
  const choice = (inputType: string, checked: boolean, text: string) => event('click', { checked, element: { tag: 'input', inputType, text } });
  const actions = normalizeEvents([
    event('click', { element: { tag: 'select' } }), event('select', { value: 'pro', element: { tag: 'select', text: 'Plan' } }),
    choice('checkbox', true, 'Gift'), choice('checkbox', false, 'Gift'), choice('radio', true, 'Yearly'), event('click', { element: { tag: 'input', inputType: 'submit', name: 'save' } }),
  ]);
  expect(actions.map(action => [action.type, action.label])).toEqual([
    ['select', 'Select "pro" in Plan'], ['click', 'Check Gift'], ['click', 'Uncheck Gift'], ['click', 'Choose Yearly'], ['click', 'Click save'],
  ]);
});

test('every interaction that normalization drops for lack of a selector is described as missed', () => {
  const lost = (type: RecordedEvent['type'], overrides: Partial<RecordedEvent> = {}) => missedInteraction(event(type, { selector: undefined, ...overrides }));
  expect(lost('click', { element: { tag: 'button', text: 'Save' } })).toContain('Click on "Save"');
  expect(lost('click', { element: { tag: 'input', inputType: 'radio', name: 'plan' } })).toContain('Click on "plan"');
  expect(lost('select', { value: 'secret-choice', element: { tag: 'select', name: 'plan' } })).toBe('Selection on "plan" (no reliable way to find it again)');
  expect(lost('input', { value: 'secret-text' })).toBe('Typing on "discount" (no reliable way to find it again)');
  expect(lost('submit', { viaClick: false })).toContain('Form submission');
  // Focusing a field and the submit event behind a recorded button click lose nothing.
  expect(lost('click')).toBeUndefined();
  expect(lost('click', { element: { tag: 'select' } })).toBeUndefined();
  expect(lost('submit', { viaClick: true })).toBeUndefined();
  expect(missedInteraction(event('click'))).toBeUndefined();
});
