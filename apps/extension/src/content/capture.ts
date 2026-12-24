// BugReel interaction capture. This bundled content script is injected by the service worker into a
// dedicated isolated world of the selected tab's main frame (never into the page's own JavaScript world).
// It reports interactions through a per-session CDP binding. It never reads password fields, and it
// only reads other typed values when the user enabled value recording for this session.
import { ARIA_ROLES, cssEscape, cssString, plain, redactText, type AriaRole, type ElementInfo, type Selector, type ValueOmission } from '../../../../packages/core/src/index';

type Config = { sessionId: string; token: string; bindingName: string; recordValues: boolean; paused: boolean };
type Controller = { sessionId: string; setPaused(paused: boolean): void; flush(): void; shutdown(): void; hideIndicator(hidden: boolean): void };
type Scope = typeof globalThis & { __bugreelCapture?: Controller; __bugreelCaptureMain?: (config: Config) => void } & Record<string, unknown>;
const scope = globalThis as Scope;

const VALUE_TYPES = ['', 'text', 'search', 'url', 'number', 'email', 'tel', 'password', 'date', 'datetime-local', 'month', 'time', 'week', 'range', 'color'];
const TEST_ATTRIBUTES = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [onclick], [tabindex]:not([tabindex="-1"])';
// Regions whose text is typed by the user. Inputs hold no text nodes; a textarea's can mirror its value (React does this).
const EDITABLE = '[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i], [role="textbox"], [role="searchbox"], textarea';
const ROLE_QUERY: Record<AriaRole, string> = {
  button: 'button, input[type="submit" i], input[type="button" i], input[type="reset" i], input[type="image" i], [role="button"]',
  link: 'a[href], [role="link"]', checkbox: 'input[type="checkbox" i], [role="checkbox"]', radio: 'input[type="radio" i], [role="radio"]',
  tab: '[role="tab"]', menuitem: '[role="menuitem"]', option: 'option, [role="option"]', switch: '[role="switch"]',
  textbox: 'input, textarea, [role="textbox"]', combobox: 'select, input[list], [role="combobox"]', searchbox: 'input[type="search" i], [role="searchbox"]', spinbutton: 'input[type="number" i], [role="spinbutton"]',
};
const SENSITIVE_HINT = new RegExp([
  /pass(?:word|code|phrase|port)|(?<!com|by|sur|tres|over|under)pass(?!eng|age|ing|ion|ive)|pwd|secret|token|otp|one.?time|2fa|mfa|totp|(?:2|two).?factor|\bpin\b/,
  /verification|(?:verify|digit|sms|log.?in|access|auth\w*|confirmation).?code|code\b.{0,20}\b(?:sent|texted|emailed)\b|security.?(?:code|answer|question)|api.?key|private.?key/,
  /(?<!head|micro|mega|ear)phone(?!tic|mes?\b)|\btel(?:no|nr|num|number)?\d*\b|(?<!auto)mobile|(?<!\bvoic)e-?mail|\be[ .]mail/,
  /cvv|cvc|csc|card.?(?:number|no|holder)|cc.?num|name.?on.{0,5}card|expir(?:y|es|ation)|(?:card|\bcc).?exp\b|\bexp.?(?:date|month|year)\b|valid.?thru|credit|iban|account.?(?:number|no)|routing|sort.?code/,
  /ssn|social.?security|tax.?id|birth|dob\b|salary|licen[cs]e.?(?:number|no)/,
].map(pattern => pattern.source).join('|'), 'i');
const SENSITIVE_AUTOCOMPLETE = /^(cc-|one-time-code|username|email|tel|bday|street-address|address-line|address-level|postal-code|name|given-name|family-name|additional-name|honorific|nickname|organization|webauthn|transaction|sex)/;

/** Whether a field's names and labels suggest a secret or personal value. "homeTel" and "user_pin" are also tested as separate words. */
export const looksSensitive = (text: string) => SENSITIVE_HINT.test(`${text} ${text.replace(/([a-z\d])([A-Z])|_/g, '$1 $2')}`);

const count = (selector: string) => { try { return document.querySelectorAll(selector).length; } catch { return 0; } };
const redacted = (value: string) => redactText(value, 400) !== value;
const autoId = (id: string) => id.length > 60 || /^\d|[0-9a-f]{8,}|\d{4,}|^:r|^(ember|react|mui|radix|headlessui|rc_|jsx-|__)/i.test(id);
const isFormControl = (el: Element): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
const inputType = (el: Element) => el instanceof HTMLInputElement ? (el.getAttribute('type') || '').toLowerCase() : '';
const isValueField = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && VALUE_TYPES.includes(inputType(el)));

function roleOf(el: Element): AriaRole | undefined {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return (ARIA_ROLES as readonly string[]).includes(explicit) ? explicit as AriaRole : undefined;
  const tag = el.localName;
  if (tag === 'button') return 'button';
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : undefined;
  if (tag === 'option') return 'option';
  if (tag === 'textarea') return 'textbox';
  if (el instanceof HTMLSelectElement) return el.multiple || el.size > 1 ? undefined : 'combobox';
  if (el instanceof HTMLInputElement) {
    const type = inputType(el);
    if (type === 'checkbox' || type === 'radio') return type;
    if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
    if (el.hasAttribute('list')) return 'combobox';
    if (type === 'search') return 'searchbox';
    if (type === 'number') return 'spinbutton';
    if (['', 'text', 'email', 'tel', 'url'].includes(type)) return 'textbox';
  }
  return undefined;
}

const isEditable = (el: Element) => !!el.closest(EDITABLE) || (el instanceof HTMLElement && el.isContentEditable) || document.designMode === 'on';

/** Visible text without the content of editable regions, which is what the user typed and never names anything. */
function textOf(node: Element): string {
  if (isEditable(node)) return '';
  if (!node.querySelector(EDITABLE)) return plain((node as HTMLElement).innerText ?? node.textContent ?? '', 200);
  return plain([...node.childNodes].map(child => {
    if (!(child instanceof Element)) return child instanceof Text ? child.data : '';
    const { display } = getComputedStyle(child);
    return display === 'none' ? '' : display === 'inline' ? textOf(child) : ` ${textOf(child)} `;
  }).join(''), 200);
}

function labelOf(el: Element) {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map(id => document.getElementById(id)).filter((node): node is HTMLElement => !!node).map(textOf).join(' ');
    if (text.trim()) return plain(text, 200);
  }
  const aria = el.getAttribute('aria-label');
  if (aria?.trim()) return plain(aria, 200);
  if (isFormControl(el) && el.labels?.length) return plain([...el.labels].map(textOf).join(' '), 200);
  return '';
}

function accessibleName(el: Element) {
  const label = labelOf(el);
  if (label) return label;
  if (el instanceof HTMLInputElement) {
    const type = inputType(el);
    if (type === 'submit' || type === 'reset' || type === 'button') return plain(el.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : ''), 200);
    if (type === 'image') return plain(el.alt || '', 200);
  }
  if (isFormControl(el) || isEditable(el)) return plain(el.getAttribute('title') || el.getAttribute('placeholder') || '', 200);
  const content = textOf(el);
  if (content) return content;
  const image = [...el.querySelectorAll('img[alt]')].find(img => !isEditable(img));
  return plain(image?.getAttribute('alt') || el.getAttribute('title') || '', 200);
}

function countRole(role: AriaRole, name: string) {
  const candidates = document.querySelectorAll(ROLE_QUERY[role]);
  if (candidates.length > 2000) return Infinity;
  let matches = 0;
  for (const candidate of candidates) if (roleOf(candidate) === role && accessibleName(candidate) === name) matches++;
  return matches;
}

function countLabel(label: string) {
  let matches = 0;
  for (const candidate of document.querySelectorAll('input, textarea, select, [aria-label], [aria-labelledby]')) if (labelOf(candidate) === label) matches++;
  return matches;
}

function cssPath(el: Element) {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && parts.length < 12) {
    const tag = cssEscape(node.localName);
    if (node !== el && node.id && !autoId(node.id) && count(`#${cssEscape(node.id)}`) === 1) { parts.unshift(`#${cssEscape(node.id)}`); break; }
    const parent: Element | null = node.parentElement;
    if (!parent) { parts.unshift(tag); break; }
    const siblings = [...parent.children].filter(child => child.localName === node!.localName);
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return parts.join(' > ');
}

/** Picks the most stable unique selector: test IDs, then role + accessible name, labels, placeholders, IDs, names, and finally a positional CSS path. */
function selectorFor(el: Element): Selector | undefined {
  for (const attribute of TEST_ATTRIBUTES) {
    const value = el.getAttribute(attribute);
    if (!value || value.length > 200) continue;
    const css = `[${attribute}=${cssString(value)}]`;
    if (count(css) === 1) return attribute === 'data-testid' ? { kind: 'testId', value, confidence: 'stable' } : { kind: 'css', value: css, confidence: 'stable' };
  }
  const role = roleOf(el);
  if (role) {
    const name = accessibleName(el);
    if (name && name.length <= 80 && !redacted(name) && countRole(role, name) === 1) return { kind: 'role', role, value: name, confidence: 'stable' };
  }
  if (isFormControl(el)) {
    const label = labelOf(el);
    if (label && label.length <= 80 && !redacted(label) && countLabel(label) === 1) return { kind: 'label', value: label, confidence: 'stable' };
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && placeholder.length <= 80 && !redacted(placeholder) && count(`[placeholder=${cssString(placeholder)}]`) === 1) return { kind: 'placeholder', value: placeholder, confidence: 'stable' };
  }
  if (el.id && !autoId(el.id) && count(`#${cssEscape(el.id)}`) === 1) return { kind: 'css', value: `#${cssEscape(el.id)}`, confidence: 'stable' };
  const name = el.getAttribute('name');
  if (name && name.length <= 100) {
    const css = `${cssEscape(el.localName)}[name=${cssString(name)}]`;
    if (count(css) === 1) return { kind: 'css', value: css, confidence: 'stable' };
  }
  const path = cssPath(el);
  if (path && count(path) === 1) return { kind: 'css', value: path, confidence: 'fallback' };
  return undefined;
}

function describe(el: Element): { selector?: Selector; element: ElementInfo } {
  const clean = (value: string | null | undefined, max = 80) => value ? redactText(plain(value, max), max) || undefined : undefined;
  const element: ElementInfo = {
    tag: el.localName.slice(0, 40),
    testId: clean(el.getAttribute('data-testid')),
    id: clean(el.id),
    name: clean(el.getAttribute('name')),
    ariaLabel: clean(labelOf(el)),
    placeholder: clean(el.getAttribute('placeholder')),
    text: isFormControl(el) && !(el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(inputType(el))) ? undefined : clean(accessibleName(el)),
    inputType: el instanceof HTMLInputElement ? inputType(el) || 'text' : undefined,
    role: roleOf(el),
  };
  return { selector: selectorFor(el), element };
}

function shortName(el: Element, kind = el.localName) {
  const name = accessibleName(el);
  return `${kind}${name && !redacted(name) ? ` "${plain(name, 40)}"` : ''}`;
}

function sensitivity(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): ValueOmission | null {
  if (el instanceof HTMLInputElement && inputType(el) === 'password') return 'password';
  const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
  if (autocomplete.includes('current-password') || autocomplete.includes('new-password')) return 'password';
  const security = getComputedStyle(el).getPropertyValue('-webkit-text-security');
  if (security && security !== 'none') return 'password';
  if (el.closest('[data-private], [data-sensitive], [data-bugreel-private]')) return 'sensitive';
  if (el instanceof HTMLInputElement && ['email', 'tel', 'hidden'].includes(inputType(el))) return 'sensitive';
  if (autocomplete.some(token => SENSITIVE_AUTOCOMPLETE.test(token))) return 'sensitive';
  if (looksSensitive([el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder'), labelOf(el)].join(' '))) return 'sensitive';
  return null;
}

function createIndicator() {
  const host = document.createElement('bugreel-recording-indicator');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; right: 12px; bottom: 12px; pointer-events: none;';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = '.pill{display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:#111827;color:#fff;font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:.92}.dot{width:8px;height:8px;border-radius:50%;background:#ef4444}.paused .dot{background:#f59e0b}';
  const pill = document.createElement('div');
  pill.className = 'pill';
  const dot = document.createElement('span');
  dot.className = 'dot';
  const label = document.createElement('span');
  pill.append(dot, label);
  root.append(style, pill);
  const attach = () => { if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host); };
  if (document.documentElement) attach(); else document.addEventListener('DOMContentLoaded', attach, { once: true });
  return {
    update(paused: boolean) { pill.classList.toggle('paused', paused); label.textContent = paused ? 'BugReel paused' : 'BugReel recording'; attach(); },
    hide(hidden: boolean) { host.style.display = hidden ? 'none' : ''; },
    remove() { host.remove(); },
  };
}

function main(config: Config) {
  if (window !== window.top) return;
  const existing = scope.__bugreelCapture;
  if (existing?.sessionId === config.sessionId) return;
  existing?.shutdown();
  const binding = scope[config.bindingName];
  if (typeof binding !== 'function') return;
  const emit = binding as (payload: string) => void;
  const doc = crypto.randomUUID();
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const indicator = createIndicator();
  let sequence = 0;
  let paused = config.paused;
  let active = true;
  // `from` and `to` are the times of the first and last edit; the step is reported later but happened then.
  let pending: { element: HTMLInputElement | HTMLTextAreaElement; timer: number; from: number; to: number } | null = null;
  let clickedSubmitter: Element | null = null;
  let lastInput: HTMLInputElement | HTMLTextAreaElement | null = null;
  // The field in which Enter was the latest user action: a submission that follows is its effect, not another step.
  let entered: HTMLInputElement | null = null;
  /** Enter in a text area or on a custom control, reported once the page is known to have handled it. */
  let lateEnter: { event: KeyboardEvent; report: () => void } | null = null;
  const reported = new WeakMap<Element, number>();
  // Fields edited since their last report. Deduplication uses this flag, never the field's value, so
  // password, sensitive, and not-recorded fields are never read (not even to compare or hash them).
  const dirty = new WeakSet<Element>();
  // Fields once identified as password or sensitive stay protected for this document's recording, even if the page
  // later changes their type or attributes (for example a "show password" toggle). Only metadata is kept here.
  const protectedFields = new WeakMap<Element, ValueOmission>();
  const capturing = () => active && !paused;

  function emitRaw(payload: Record<string, unknown>) {
    try { emit(JSON.stringify({ v: 1, sessionId: config.sessionId, token: config.token, doc, seq: sequence++, ts: Date.now(), url: location.href, ...payload })); } catch { /* binding removed after stop */ }
  }
  function send(payload: Record<string, unknown>) {
    if (capturing()) emitRaw(payload);
  }
  /** Tells the worker which capture state this document is actually in, so the panel only shows what the page confirmed. */
  function acknowledge() {
    if (active) emitRaw({ kind: 'state', paused });
  }
  function unsupported(reason: string, description: string, element?: Element) {
    if (element) {
      const last = reported.get(element) ?? 0;
      if (Date.now() - last < 5000) return;
      reported.set(element, Date.now());
    }
    send({ kind: 'unsupported', reason, description: plain(description, 200) });
  }
  /** The capture policy is decided from element metadata before any value access. */
  function policy(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): ValueOmission | null {
    const omitted = protectedFields.get(element) ?? sensitivity(element);
    if (omitted) { protectedFields.set(element, omitted); return omitted; }
    return config.recordValues ? null : 'not-recorded';
  }
  /** Reads `value` only when the policy says the value will be transmitted. Callers must check capturing() first. */
  function valuePayload(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
    const omitted = policy(element);
    return omitted ? { valueOmitted: omitted } : { value: String(element.value).slice(0, 2000) };
  }
  function settleEnter() {
    if (!lateEnter?.event.defaultPrevented || lateEnter.event.eventPhase !== 0) return; // not handled, or still being handled
    const { report } = lateEnter;
    lateEnter = null;
    report();
  }
  function flushPending() {
    settleEnter();
    if (!pending) return;
    const { element, timer, from, to } = pending;
    clearTimeout(timer);
    pending = null;
    // Nothing is read or reported while paused or after stop; the edit stays unreported (a recording gap).
    if (!capturing()) { dirty.delete(element); return; }
    const described = describe(element);
    dirty.delete(element);
    if (!described.selector) return unsupported('no-selector', `Typing in ${shortName(element)} could not be given a reliable selector`, element);
    send({ kind: 'interaction', type: 'input', ts: to, editedFrom: from, ...described, ...valuePayload(element) });
  }

  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    flushPending();
    const origin = event.composedPath()[0];
    if (origin instanceof Element && origin !== event.target && origin.getRootNode() instanceof ShadowRoot) return unsupported('shadow-dom', `Click inside the web component ${shortName(event.target)} was not recorded`, event.target);
    const target = event.target;
    const label = target.closest('label');
    if (label?.control && !label.control.contains(target) && !target.closest('a, button, input, select, textarea')) return;
    const element = target.closest(INTERACTIVE) ?? target;
    if (element === document.body || element === document.documentElement) return;
    if (element instanceof HTMLElement && element.isContentEditable) return;
    if (element instanceof HTMLInputElement && inputType(element) === 'file') return unsupported('file-input', `File selection in ${shortName(element)} cannot be recorded`, element);
    if ((element instanceof HTMLButtonElement && element.type === 'submit') || (element instanceof HTMLInputElement && ['submit', 'image'].includes(inputType(element)))) {
      if (event.detail === 0 && entered && element.form === entered.form) return; // Chrome's own click for Enter in a field
      clickedSubmitter = element;
      setTimeout(() => { if (clickedSubmitter === element) clickedSubmitter = null; }, 0);
    }
    // The value of a slider or colour field is the step; a click would replay in the middle of the slider.
    if (['range', 'color'].includes(inputType(element))) return;
    const described = describe(element);
    if (!described.selector) return unsupported('no-selector', `Click on ${shortName(element)} could not be given a reliable selector`, element);
    send({ kind: 'interaction', type: 'click', ...described });
  }, options);

  // Drafts cannot repeat these gestures. A double click also stays recorded as its two clicks. In a text field they only
  // select or edit text, which is recorded as typing.
  for (const [type, gesture] of [['dblclick', 'Double click'], ['contextmenu', 'Right click']]) document.addEventListener(type, event => {
    if (!event.isTrusted || !capturing() || !(event.target instanceof Element)) return;
    const target = event.target;
    if (isValueField(target) && !target.readOnly) return;
    flushPending();
    const element = target.closest(INTERACTIVE) ?? target;
    const name = element === document.body || element === document.documentElement ? 'the page' : isEditable(element) ? shortName(element, 'the text editor') : shortName(element);
    unsupported('drag-drop', `${gesture} on ${name} cannot be replayed`);
  }, options);
  document.addEventListener('pointerdown', () => { entered = null; }, options);

  document.addEventListener('input', event => {
    if (!event.isTrusted || !capturing()) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.isContentEditable) return unsupported('contenteditable', `Typing in ${shortName(target, 'the rich-text editor')} cannot be replayed`, target);
    if (!isValueField(target)) return;
    policy(target); // latch sensitivity when the edit happens, before the page can change the field's attributes
    lastInput = target;
    dirty.add(target);
    if (pending && pending.element !== target) flushPending();
    if (pending) clearTimeout(pending.timer);
    const now = Date.now();
    pending = { element: target, timer: setTimeout(flushPending, 600) as unknown as number, from: pending?.from ?? now, to: now };
  }, options);

  document.addEventListener('change', event => {
    if (!capturing()) return;
    const target = event.target;
    if (target instanceof HTMLInputElement && inputType(target) === 'file') return unsupported('file-input', `File selection in ${shortName(target)} cannot be recorded`, target);
    // Select changes are accepted even when synthetic: automation tools set the value and dispatch the event
    // themselves, and pages rarely fire change on a select without a real selection.
    if (!event.isTrusted && !(target instanceof HTMLSelectElement)) return;
    if (target instanceof HTMLSelectElement) {
      flushPending();
      const described = describe(target);
      if (!described.selector) return unsupported('no-selector', `Selection in ${shortName(target)} could not be given a reliable selector`, target);
      return send({ kind: 'interaction', type: 'select', ...described, ...(target.multiple ? { valueOmitted: 'sensitive' } : valuePayload(target)) });
    }
    if (!isValueField(target)) return;
    if (pending?.element === target) return flushPending();
    // A blur-time change after the debounced flush already reported this edit carries nothing new.
    if (!dirty.has(target)) return;
    dirty.delete(target);
    const described = describe(target);
    if (!described.selector) return;
    send({ kind: 'interaction', type: 'change', ...described, ...valuePayload(target) });
  }, options);

  /** Enter in a field or on a custom control. Runs before the page's handlers, which may clear the field or remove it. */
  function onEnter(event: KeyboardEvent, target: Element) {
    const field = isValueField(target);
    if (field) flushPending();
    if (!capturing() || event.repeat) return;
    // Native buttons and links turn Enter into a click, and an editor has its own note.
    if (!field && (isEditable(target) || !target.matches(INTERACTIVE) || target.matches('a[href], button, input, select, summary'))) return;
    const modifier = event.ctrlKey ? 'Ctrl' : event.metaKey ? 'Meta' : event.altKey ? 'Alt' : '';
    if (modifier) return unsupported('keyboard', `Pressed ${modifier}+Enter in ${shortName(target)}; keyboard shortcuts are not replayed`);
    const described = describe(target);
    const name = shortName(target);
    const ts = Date.now();
    const report = (late = {}) => described.selector ? send({ kind: 'interaction', type: 'submit', viaClick: false, ts, ...late, ...described })
      : unsupported('no-selector', `Pressing Enter in ${name} could not be given a reliable selector`, target);
    if (target instanceof HTMLInputElement) { entered = target; return report(); }
    if (!field && roleOf(target)) return report();
    // In a text area Enter is a line break, part of its value, unless the page handles the key. That is known only after
    // the page's handlers ran; `editedFrom` puts address changes they made behind the step.
    lateEnter = { event, report: () => report({ editedFrom: ts }) };
    setTimeout(settleEnter, 0);
  }

  document.addEventListener('keypress', event => {
    if (!event.isTrusted || event.key !== 'Enter' || !lateEnter) return;
    lateEnter.event = event;
    setTimeout(settleEnter, 0);
  }, options);

  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing) return;
    const target = event.target;
    settleEnter();
    entered = lateEnter = null;
    if (event.key === 'Enter' && target instanceof Element) onEnter(event, target);
    else if (event.key === 'Escape') {
      flushPending();
      unsupported('keyboard', 'Pressed Escape; keyboard shortcuts are not replayed');
    }
  }, options);

  document.addEventListener('submit', event => {
    flushPending();
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form || (entered && entered.form === form)) return;
    const input = lastInput && form.contains(lastInput) ? lastInput : form.querySelector<HTMLInputElement>('input:not([type="hidden" i]):not([type="password" i]):not([type="submit" i]):not([type="button" i])');
    const viaClick = !!clickedSubmitter && event.submitter === clickedSubmitter;
    if (viaClick) return;
    if (!input) return unsupported('no-selector', 'A form was submitted without a recordable input');
    const described = describe(input);
    if (!described.selector) return unsupported('no-selector', `Form submission from ${shortName(input)} could not be given a reliable selector`, input);
    send({ kind: 'interaction', type: 'submit', viaClick: false, ...described });
  }, options);

  document.addEventListener('drop', event => {
    if (event.isTrusted) unsupported('drag-drop', 'Drag and drop cannot be recorded');
  }, options);

  document.addEventListener('focusin', event => {
    const target = event.target;
    if (isValueField(target) || target instanceof HTMLSelectElement) policy(target);
  }, options);
  // Any field that is a password field while this script runs, or that the page switches away from type=password,
  // keeps the password policy. Reads only the type attribute, never the value.
  for (const field of document.querySelectorAll('input[type="password" i]')) protectedFields.set(field, 'password');
  const typeChanges = new MutationObserver(records => {
    for (const record of records) if (record.target instanceof HTMLInputElement && record.oldValue?.trim().toLowerCase() === 'password') protectedFields.set(record.target, 'password');
  });
  typeChanges.observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });

  let lastFrameNotice = 0;
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement && Date.now() - lastFrameNotice > 2000) {
        lastFrameNotice = Date.now();
        flushPending();
        unsupported('frame', 'Interaction inside an embedded frame was not recorded');
      }
    }, 0);
  }, { signal: listeners.signal });
  window.addEventListener('pagehide', flushPending, { capture: true, signal: listeners.signal });

  indicator.update(paused);
  scope.__bugreelCapture = {
    sessionId: config.sessionId,
    // Pausing flushes the current edit first (still recording); resuming discards anything queued meanwhile.
    // Either way the page then confirms its new state to the worker.
    setPaused(next) { if (next) flushPending(); else if (pending) { clearTimeout(pending.timer); pending = null; } paused = next; indicator.update(paused); acknowledge(); },
    flush: flushPending,
    // Stop flushes the current edit while still recording, then nothing is read or sent again.
    shutdown() { flushPending(); active = false; listeners.abort(); typeChanges.disconnect(); indicator.remove(); if (scope.__bugreelCapture?.sessionId === config.sessionId) delete scope.__bugreelCapture; },
    hideIndicator: hidden => indicator.hide(hidden),
  };
  acknowledge();
}

scope.__bugreelCaptureMain = main;
