import { test, expect } from '@playwright/test';
import { checkCommand, detachReason, finishSession, interruption, orphanedSessions } from '../src/background/lifecycle';
import { consoleItem, exceptionItem, httpItem, parsePayload, pngSize, selectorLooksSensitive, transportItem } from '../src/background/transform';
import { looksSensitive } from '../src/content/capture';
import { recordability } from '../src/shared/urls';
import type { SessionRecord } from '../src/shared/types';

const identity = { sessionId: 's-1', token: 't-1', origin: 'https://shop.example', recordValues: false };
const base = { v: 1, sessionId: 's-1', token: 't-1', doc: 'd-1', seq: 0, ts: 1_700_000_000_000, url: 'https://shop.example/cart' };
const click = { ...base, kind: 'interaction', type: 'click', selector: { kind: 'testId', value: 'checkout', confidence: 'stable' }, element: { tag: 'button', text: 'Checkout' } };
const json = (value: unknown) => JSON.stringify(value);

test('payloads are validated: session identity, origin, structure, and size', () => {
  expect(parsePayload(json(click), identity)).toMatchObject({ kind: 'interaction', type: 'click', selector: { kind: 'testId', value: 'checkout' } });
  for (const bad of [
    { ...click, sessionId: 'other' }, { ...click, token: 'wrong' }, { ...click, v: 2 }, { ...click, url: 'https://evil.example/' }, { ...click, url: 'javascript:alert(1)' },
    { ...click, type: 'eval' }, { ...click, selector: { kind: 'xpath', value: '//a', confidence: 'stable' } }, { ...click, selector: { kind: 'role', value: 'x', confidence: 'stable' } },
    { ...click, element: { tag: 'x'.repeat(41) } }, { ...click, element: 'button' }, { ...click, doc: '' }, { ...click, seq: -1 }, { ...click, kind: 'unsupported', reason: 'magic', description: 'x' },
    { ...click, value: 'x', valueOmitted: 'password' }, { ...base, kind: 'interaction', type: 'input', selector: click.selector, element: click.element },
  ]) expect(parsePayload(json(bad), identity), json(bad)).toBeNull();
  expect(parsePayload('not json', identity)).toBeNull();
  expect(parsePayload(json({ ...click, element: { tag: 'button', text: 'x'.repeat(20_000) } }), identity)).toBeNull();
  expect(parsePayload(42, identity)).toBeNull();
});

test('capture-state acknowledgements carry only a boolean and the same session identity', () => {
  expect(parsePayload(json({ ...base, kind: 'state', paused: true }), identity)).toEqual({ kind: 'state', doc: 'd-1', ts: base.ts, url: base.url, paused: true });
  for (const bad of [{ ...base, kind: 'state' }, { ...base, kind: 'state', paused: 'yes' }, { ...base, kind: 'state', paused: true, token: 'wrong' }, { ...base, kind: 'state', paused: true, url: 'https://evil.example/' }]) {
    expect(parsePayload(json(bad), identity), json(bad)).toBeNull();
  }
});

test('exceptions are stored as Chrome reports them: V8 error header, or the thrown value for non-Error throws', () => {
  const now = Date.parse('2026-09-01T10:00:01.000Z');
  const startedAt = '2026-09-01T10:00:00.000Z';
  // Shapes observed from Runtime.exceptionThrown in Chromium 153.
  const cases: [Record<string, unknown>, string][] = [
    [{ type: 'object', subtype: 'error', className: 'TypeError', description: "TypeError: Cannot read properties of null (reading 'cart')\n    at x (https://shop.example/app.js:1:1)" }, "TypeError: Cannot read properties of null (reading 'cart')"],
    [{ type: 'object', subtype: 'error', className: 'CheckoutError', description: 'CheckoutError: Custom failure\n    at y' }, 'CheckoutError: Custom failure'],
    [{ type: 'string', value: 'String thrown while rendering cart' }, 'String thrown while rendering cart'],
    [{ type: 'object', className: 'Object', description: 'Object' }, 'Object'],
  ];
  for (const [exception, message] of cases) expect(exceptionItem({ text: 'Uncaught', exception }, 'e', startedAt, now).message).toBe(message);
});

test('typed values are dropped by the worker unless the session records values; sensitive omissions are preserved', () => {
  const typed = { ...base, kind: 'interaction', type: 'input', selector: click.selector, element: { tag: 'input' }, value: 'SAVE20' };
  expect(parsePayload(json(typed), identity)).toMatchObject({ valueOmitted: 'not-recorded' });
  expect(parsePayload(json(typed), identity)).not.toHaveProperty('value');
  expect(parsePayload(json(typed), { ...identity, recordValues: true })).toMatchObject({ value: 'SAVE20' });
  expect(parsePayload(json({ ...typed, value: undefined, valueOmitted: 'password' }), { ...identity, recordValues: true })).toMatchObject({ valueOmitted: 'password' });
  const element = parsePayload(json({ ...click, element: { tag: 'button', text: 'Signed in as alice@example.com' } }), identity);
  expect(element?.kind === 'interaction' && element.element.text).toBe('Signed in as [REDACTED:email]');
  expect(selectorLooksSensitive({ kind: 'text', value: 'alice@example.com', confidence: 'fallback' })).toBe(true);
  expect(selectorLooksSensitive({ kind: 'testId', value: 'checkout', confidence: 'stable' })).toBe(false);
});

test('CDP diagnostics become bounded, redacted evidence', () => {
  const startedAt = '2026-09-01T10:00:00.000Z';
  const now = Date.parse(startedAt) + 1500;
  const item = consoleItem({ type: 'error', args: [{ type: 'string', value: 'Failed for bob@example.com' }, { type: 'object', subtype: 'error', description: 'TypeError: boom\n    at x' }], stackTrace: { callFrames: [{ functionName: 'submit', url: 'https://shop.example/app.js?token=abc123', lineNumber: 9, columnNumber: 4 }] } }, 'c1', startedAt, now);
  expect(item).toMatchObject({ kind: 'console', message: 'Failed for [REDACTED:email] TypeError: boom', elapsedMs: 1500, url: 'https://shop.example/app.js?token=REDACTED', line: 10, column: 5 });
  expect(consoleItem({ type: 'log', args: [] }, 'c2', startedAt, now)).toBeNull();
  const exception = exceptionItem({ text: 'Uncaught', exception: { type: 'object', subtype: 'error', description: 'Error: Fixture exception\n    at click (https://shop.example/app.js:3:1)' }, stackTrace: { callFrames: Array.from({ length: 9 }, (_, index) => ({ functionName: `f${index}`, url: 'https://shop.example/app.js', lineNumber: index, columnNumber: 0 })) } }, 'e1', startedAt, now);
  expect(exception).toMatchObject({ kind: 'exception', message: 'Error: Fixture exception' });
  expect(exception.stack).toHaveLength(5);
  expect(httpItem({ method: 'POST', url: 'https://shop.example/api/checkout?session=abc' }, { status: 500, statusText: 'Internal Server Error' }, 'Fetch', 'n1', startedAt, now)).toMatchObject({ kind: 'http', status: 500, url: 'https://shop.example/api/checkout?session=REDACTED', resourceType: 'Fetch' });
  expect(httpItem({ method: 'GET', url: 'https://shop.example/' }, { status: 200 }, 'Document', 'n2', startedAt, now)).toBeNull();
  expect(transportItem({ method: 'GET', url: 'https://shop.example/x' }, { errorText: 'net::ERR_ABORTED', canceled: true }, 'Fetch', 'n3', startedAt, now)).toBeNull();
  expect(transportItem({ method: 'GET', url: 'https://shop.example/x' }, { errorText: 'net::ERR_EMPTY_RESPONSE' }, 'Fetch', 'n4', startedAt, now)).toMatchObject({ kind: 'transport', error: 'net::ERR_EMPTY_RESPONSE' });
  expect(pngSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 0, 0, 0, 0, 200]))).toEqual({ width: 256, height: 200 });
  expect(pngSize(new Uint8Array(10))).toBeNull();
});

test('lifecycle rules: valid commands per state, interruption messages, gap closing, and orphan detection', () => {
  expect(checkCommand('start', null)).toBeNull();
  expect(checkCommand('start', 'recording')).toMatch(/already in progress/);
  expect(checkCommand('pause', 'paused')).toMatch(/already paused/);
  expect(checkCommand('resume', 'recording')).toMatch(/not paused/);
  expect(checkCommand('stop', 'stopping')).toMatch(/already stopping/);
  expect(checkCommand('screenshot', null)).toMatch(/only be captured/);
  expect(checkCommand('screenshot', 'paused')).toBeNull();
  expect(detachReason('canceled_by_user')).toBe('debugger-detached');
  expect(detachReason('target_closed')).toBe('tab-closed');
  expect(interruption('cross-origin-navigation', 'Destination: https://other.example.').message).toContain('Destination: https://other.example.');

  const session: SessionRecord = {
    id: 'a', status: 'paused', startedAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:05.000Z', tabId: 1, startUrl: 'https://shop.example/', origin: 'https://shop.example',
    recordValues: false, browser: null, viewport: null, interruption: null, notes: [], hasScreenshot: false,
    gaps: [{ id: 'g', reason: 'paused', startedAt: '2026-09-01T10:00:03.000Z', endedAt: null, startElapsedMs: 3000, endElapsedMs: null }],
    counts: { interactions: 0, console: 0, network: 0, unsupported: 0, dropped: 0 },
  };
  const finished = finishSession({ ...session, gaps: session.gaps.map(gap => ({ ...gap })) }, 'interrupted', '2026-09-01T10:00:10.000Z', interruption('browser-restart'));
  expect(finished).toMatchObject({ status: 'interrupted', stoppedAt: '2026-09-01T10:00:10.000Z', interruption: { reason: 'browser-restart' } });
  expect(finished.gaps[0]).toMatchObject({ endedAt: '2026-09-01T10:00:10.000Z', endElapsedMs: 10_000 });
  expect(finishSession({ ...session }, 'completed', '2026-09-01T10:00:10.000Z', interruption('tab-closed')).interruption).toBeNull();
  expect(orphanedSessions([session, { ...session, id: 'b', status: 'completed' }, { ...session, id: 'c', status: 'recording' }], 'c').map(item => item.id)).toEqual(['a']);
});

test('recordability explains restricted, local, and non-web pages', () => {
  expect(recordability('https://shop.example/cart')).toEqual({ supported: true });
  expect(recordability('http://localhost:3000/')).toEqual({ supported: true });
  expect(recordability('chrome://extensions')).toMatchObject({ supported: false, reason: expect.stringContaining('chrome://') });
  expect(recordability('file:///C:/report.html')).toMatchObject({ supported: false, reason: expect.stringContaining('file://') });
  expect(recordability('https://chromewebstore.google.com/detail/x')).toMatchObject({ supported: false, reason: expect.stringContaining('Chrome Web Store') });
  expect(recordability(undefined)).toMatchObject({ supported: false });
  expect(recordability('about:blank')).toMatchObject({ supported: false });
});

test('field names and labels that suggest a secret or contact detail are sensitive; ordinary ones are not', () => {
  for (const text of [
    // Covered since the first version; none of these may be lost.
    'Password', 'userpass', 'txtPass', 'pass', 'passwd', 'passcode', 'Passphrase', 'passkey', 'bypassword', 'Passport', 'pwd', 'Client secret', 'accessToken', 'otp', 'One-time code', 'oneTimeCode', '2FA', 'mfa', 'totp', 'PIN',
    'ssn', 'Social security number', 'Tax ID', 'CVV', 'cvc', 'CSC', 'cardNumber', 'card_no', 'ccnum', 'Credit limit', 'IBAN', 'Account number', 'Routing', 'Sort code', 'API key', 'privateKey',
    'Security code', 'Security question', 'Birth date', 'dob', 'Salary', 'Licence number', 'license no',
    'Phone', 'telephone', 'phoneNumber', 'phonetype', 'Tel', 'Tel.', 'tel_no', 'homeTel', 'tel2', 'Mobile', 'mobile_number',
    'Email', 'E-mail address', 'e mail', 'userEmail', 'user_email', 'billingemail', 'invoicemail',
    'Verification code', 'Verify code', 'Six digit code we sent you', 'Enter the 6-digit code', 'SMS code', 'Login code', 'authenticator code', 'Two-factor code', 'user_pin',
    'Card holder', 'cardholder', 'Name on card', 'Name on the card', 'Expiry', 'Expiration date', 'Expires', 'exp_month', 'expYear', 'cardExp', 'Valid thru',
  ]) expect(looksSensitive(text), text).toBe(true);
  for (const text of [
    'Passenger name', 'passengerName', 'Compass heading', 'Bypass cache', 'Passive mode', 'Passage', 'Full name', 'Home address', 'City', 'Postal code', 'Country code', 'Coupon code', 'Promo code', 'Notes', 'Search', 'Order notes', 'Unlock word',
    'Hotel', 'Intel model', 'Telescope', 'Automobile make', 'Headphones', 'Microphone', 'Phonetic spelling', 'Voicemail greeting', 'The mailing list', 'Female', 'Card title', 'Experience', 'Export name', 'Shipping method', 'Quantity',
  ]) expect(looksSensitive(text), text).toBe(false);
});

test('evidence addresses, script locations, and addresses in messages lose their values when asked to', () => {
  const startedAt = '2026-09-01T10:00:00.000Z', now = Date.parse(startedAt) + 10, url = 'https://shop.example/find?q=zebra#zebra', hidden = 'https://shop.example/find?q=REDACTED#REDACTED';
  const stackTrace = { callFrames: [{ functionName: 'find', url, lineNumber: 0, columnNumber: 0 }] };
  const items = (addresses?: { hideValues: boolean }) => [
    consoleItem({ type: 'error', args: [{ type: 'string', value: `No data from ${url}` }], stackTrace }, 'c', startedAt, now, addresses),
    exceptionItem({ exception: { type: 'object', subtype: 'error', description: `Error: ${url}` }, stackTrace }, 'e', startedAt, now, addresses),
    httpItem({ method: 'GET', url }, { status: 500 }, 'Fetch', 'h', startedAt, now, addresses),
    transportItem({ method: 'GET', url }, { errorText: 'net::ERR_FAILED' }, 'Fetch', 't', startedAt, now, addresses),
  ];
  expect(JSON.stringify(items({ hideValues: true }))).not.toContain('zebra');
  expect(items({ hideValues: true })).toEqual(JSON.parse(JSON.stringify(items()).replaceAll(url, hidden)));
  expect(items({ hideValues: false })).toEqual(items());
});
