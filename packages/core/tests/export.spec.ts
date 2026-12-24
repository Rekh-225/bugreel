import { test, expect } from '@playwright/test';
import ts from 'typescript';
import { buildRecording, exceptionMatch, generateMarkdown, generatePlaywright } from '../src/index';
import { at, checkout, event, sampleInput } from './sample';

function syntaxErrors(source: string) {
  const output = ts.transpileModule(source, { reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return (output.diagnostics ?? []).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

test('Playwright draft: unverified label, escaped steps, placeholders, and an HTTP failure-signature assertion', () => {
  const source = generatePlaywright(buildRecording(sampleInput()));
  expect(syntaxErrors(source)).toEqual([]);
  expect(source).toContain('STATUS: UNVERIFIED DRAFT. BugReel has not run this test.');
  expect(source).not.toMatch(/reproduction confirmed|bug reproduced|\bverified\b(?! draft)/i);
  expect(source).toContain('test("Checkout fails with a coupon (BugReel unverified draft)"');
  expect(source).toContain('await page.goto("https://shop.example/cart");');
  expect(source).toContain('page.getByRole("textbox", { name: "Coupon code", exact: true }).fill("SAVE20")');
  expect(source).toContain('page.getByLabel("Password", { exact: true }).fill(requiredValue("BUGREEL_VALUE_1"))');
  expect(source).toContain('function requiredValue(name: string): string');
  expect(source).toContain('if (response.request().method() === "POST" && url.origin === "https://shop.example" && url.pathname === "/api/checkout") responseStatuses.push(response.status());');
  expect(source).toContain('expect.poll(() => responseStatuses, { message: "Expected POST https://shop.example/api/checkout to return HTTP 500, as recorded", timeout: FAILURE_TIMEOUT }).toContain(500);');
  expect(source.match(/const FAILURE_TIMEOUT = 10_000;/g)).toHaveLength(1);
  expect(source.indexOf('const FAILURE_TIMEOUT')).toBeLessThan(source.indexOf('test('));
  // Observation starts right before the triggering step (the click at 3.9 s), not at the top of the test.
  expect(source.indexOf('const responseStatuses')).toBeGreaterThan(source.indexOf('3. Enter [password omitted] in Password'));
  expect(source.indexOf('const responseStatuses')).toBeLessThan(source.indexOf('4. Click Checkout'));
  expect(source).toContain('test.use({ viewport: { width: 1280, height: 800 } });');
  expect(source).not.toContain('eval(');
});

test('Playwright draft: observation starts before the action that caused a wait for an address, never between the two', () => {
  const input = sampleInput();
  const draft = (elapsedMs: number) => generatePlaywright(buildRecording({ ...input, events: [...input.events, event('navigation', elapsedMs, { url: 'https://shop.example/cart/failed', causedByAction: true })] }));
  const order = (source: string) => ['3. Enter', 'const responseStatuses', '4. Click Checkout', '5. Wait for navigation to /cart/failed'].map(part => source.indexOf(part));
  for (const elapsedMs of [3950, 4050]) { // the address changes before the failure (recorded at 4 s), or after it
    const positions = order(draft(elapsedMs));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  }
});

test('Playwright draft: no selected evidence produces an action-only draft with an explicit TODO', () => {
  const source = generatePlaywright(buildRecording(sampleInput({ review: { ...sampleInput().review, failureEvidenceId: null, actual: 'Total shows NaN\nafter applying the coupon' } })));
  expect(syntaxErrors(source)).toEqual([]);
  expect(source).toContain('// TODO: no assertion was generated.');
  expect(source).toContain('// Actual behaviour reported: Total shows NaN after applying the coupon');
  expect(source).not.toContain('expect(');
  expect(source).not.toContain('FAILURE_TIMEOUT');
});

test('Playwright draft: console and transport signatures, gaps, and unsupported steps', () => {
  const input = sampleInput({
    network: [{ id: 'net-2', kind: 'transport', method: 'GET', url: 'https://shop.example/api/stock?sku=1', error: 'net::ERR_EMPTY_RESPONSE', timestamp: at(4000), elapsedMs: 4000 }],
    gaps: [{ id: 'gap-1', reason: 'paused', startedAt: at(2500), endedAt: at(3000), startElapsedMs: 2500, endElapsedMs: 3000 }],
    unsupported: [{ id: 'uns-1', reason: 'file-input', description: 'File selection in input "Attachment" cannot be recorded', timestamp: at(3500), elapsedMs: 3500 }],
  });
  const transport = generatePlaywright(buildRecording({ ...input, review: { ...input.review, includedEvidenceIds: ['net-2'], failureEvidenceId: 'net-2' } }));
  expect(syntaxErrors(transport)).toEqual([]);
  expect(transport).toContain("page.on('requestfailed'");
  expect(transport).toContain('request.method === "GET" && url.origin === "https://shop.example" && url.pathname === "/api/stock"');
  expect(transport).toContain('to fail, as recorded", timeout: FAILURE_TIMEOUT }).toBe(true);');
  expect(transport).toContain('test.fixme(true, "BugReel: this recording has gaps.');
  expect(transport.indexOf('RECORDING GAP 1')).toBeLessThan(transport.indexOf('UNSUPPORTED STEP'));
  expect(transport.indexOf('UNSUPPORTED STEP')).toBeLessThan(transport.indexOf('Click Checkout'));

  const consoleDraft = generatePlaywright(buildRecording({ ...input, gaps: [], review: { ...input.review, failureEvidenceId: 'con-1' } }));
  expect(consoleDraft).toContain("if (message.type() === \"error\") consoleMessages.push(message.text());");
  expect(consoleDraft).toContain('consoleMessages.some(text => text.includes("Checkout failed: ORDER_SUBMISSION_FAILED for"))');
  expect(consoleDraft).toContain('message: "Expected the recorded console.error message", timeout: FAILURE_TIMEOUT }).toBe(true);');
});

test('console.assert evidence generates an assert listener; recordings without consoleType keep the error listener', () => {
  const base = sampleInput();
  const assertion = { ...base.console[0], id: 'con-assert', consoleType: 'assert' as const, message: 'Cart total must stay positive after discount' };
  const draft = generatePlaywright(buildRecording({ ...base, console: [assertion], review: { ...base.review, includedEvidenceIds: ['con-assert'], failureEvidenceId: 'con-assert' } }));
  expect(draft).toContain("if (message.type() === \"assert\") consoleMessages.push(message.text());");
  expect(draft).toContain('text.includes("Cart total must stay positive after discount")');
  expect(draft).toContain('Recorded failure: a console.assert message');
  const legacy = generatePlaywright(buildRecording({ ...base, review: { ...base.review, failureEvidenceId: 'con-1' } }));
  expect(base.console[0]).not.toHaveProperty('consoleType');
  expect(legacy).toContain("message.type() === \"error\"");
});

test('network signatures whose origin or path was redacted produce no assertion instead of matching placeholders', () => {
  const base = sampleInput();
  const redacted = { ...base.network[0], id: 'net-redacted', url: 'https://shop.example/reset/REDACTED/confirm' };
  const recording = buildRecording({ ...base, network: [redacted], review: { ...base.review, includedEvidenceIds: ['net-redacted'], failureEvidenceId: 'net-redacted' } });
  expect(recording.playwright.assertion).toBe('none');
  expect(recording.playwright.notes.join(' ')).toContain('redacted values, which are not executable');
  const source = generatePlaywright(recording);
  expect(source).not.toContain("page.on('response'");
  expect(source).toContain('// TODO: no assertion was generated.');
});

test('an unrelated origin serving the same path, method, and status is not observed by the generated listener', () => {
  const source = generatePlaywright(buildRecording(sampleInput()));
  const listener = source.match(/page\.on\('response', (response => \{[^\n]*\})\);/)![1];
  const observed = new Function('response', `const responseStatuses = []; (${listener})(response); return responseStatuses;`) as (response: unknown) => number[];
  const fake = (url: string, method = 'POST', status = 500) => ({ url: () => url, status: () => status, request: () => ({ method: () => method }) });
  expect(observed(fake('https://shop.example/api/checkout?x=1'))).toEqual([500]);
  expect(observed(fake('https://evil.example/api/checkout'))).toEqual([]);
  expect(observed(fake('https://shop.example.evil.example/api/checkout'))).toEqual([]);
  expect(observed(fake('https://shop.example/api/checkout', 'GET'))).toEqual([]);
  // Another status from the recorded endpoint is kept, so a failed check can show it.
  expect(observed(fake('https://shop.example/api/checkout', 'POST', 200))).toEqual([200]);
});

// Pairs observed in Chromium 153 (Playwright 1.63): Chrome's Runtime.exceptionThrown header, which the extension
// stores, and the { name, message } Playwright passes to pageerror for the same throw.
const EXCEPTIONS = {
  error: { stored: 'Error: Plain failure while rendering cart', observed: { name: 'Error', message: 'Plain failure while rendering cart' } },
  typeError: { stored: "TypeError: Cannot read properties of null (reading 'cart')", observed: { name: 'TypeError', message: "Cannot read properties of null (reading 'cart')" } },
  custom: { stored: 'CheckoutError: Custom failure while rendering cart', observed: { name: 'CheckoutError', message: 'Custom failure while rendering cart' } },
  string: { stored: 'String thrown while rendering cart', observed: { name: '', message: 'String thrown while rendering cart' } },
  stringWithColon: { stored: 'Cart failure: total is negative', observed: { name: 'Cart failure', message: 'total is negative' } },
  multiLine: { stored: 'Error: First line of failure text', observed: { name: 'Error', message: 'First line of failure text\nsecond line' } },
};

function exceptionDraft(message: string) {
  const base = sampleInput();
  const exception = { id: 'exc-1', kind: 'exception' as const, message, timestamp: at(4100), elapsedMs: 4100 };
  const recording = buildRecording({ ...base, console: [exception], review: { ...base.review, includedEvidenceIds: ['exc-1'], failureEvidenceId: 'exc-1' } });
  return { recording, source: generatePlaywright(recording) };
}

/** Runs the draft's own pageerror listener and check against simulated Playwright errors. */
function exceptionCheck(source: string) {
  const push = source.match(/page\.on\('pageerror', (error => [^\n]*)\);/)![1].replace('pageErrors.push(', '(');
  expect(source).toContain("'Expected the recorded uncaught exception', timeout: FAILURE_TIMEOUT }");
  const check = source.match(/expect\.poll\(\(\) => (pageErrors\.some\([^\n]*?\)\)), \{ message: 'Expected the recorded uncaught exception'/)![1];
  return new Function('errors', `const pageErrors = errors.map(${push}); return ${check};`) as (errors: { name: string; message: string }[]) => boolean;
}

test('uncaught exception drafts rebuild Chrome\'s error text from pageerror and anchor it, so other exceptions do not match', () => {
  for (const [kind, { stored, observed }] of Object.entries(EXCEPTIONS)) {
    const { recording, source } = exceptionDraft(stored);
    expect(recording.playwright.assertion, kind).toBe('failure-signature');
    expect(syntaxErrors(source), kind).toEqual([]);
    expect(source, kind).toContain("page.on('pageerror', error => pageErrors.push(error.name ? error.name + ': ' + error.message : error.message));");
    const matches = exceptionCheck(source);
    expect(matches([observed]), kind).toBe(true);
    expect(matches([]), kind).toBe(false);
    expect(matches([{ name: 'Error', message: 'An unrelated failure' }]), kind).toBe(false);
  }
  const check = (kind: keyof typeof EXCEPTIONS) => exceptionCheck(exceptionDraft(EXCEPTIONS[kind].stored).source);
  // Same message, different error type: "RangeError: x" contains "Error: x" but must not satisfy it.
  expect(check('error')([{ name: 'RangeError', message: 'Plain failure while rendering cart' }])).toBe(false);
  expect(check('typeError')([{ name: 'Error', message: "Cannot read properties of null (reading 'cart')" }])).toBe(false);
  expect(check('custom')([{ name: 'Error', message: 'Custom failure while rendering cart' }])).toBe(false);
  // A thrown string is not satisfied by an Error carrying the same text, and vice versa.
  expect(check('string')([{ name: 'Error', message: 'String thrown while rendering cart' }])).toBe(false);
  expect(check('error')([{ name: '', message: 'Plain failure while rendering cart' }])).toBe(false);
  // Same type, longer and different message that merely starts with the recorded one: rejected.
  expect(check('error')([{ name: 'Error', message: 'Plain failure while rendering cart totals for another page' }])).toBe(false);
  expect(check('custom')([{ name: 'CheckoutError', message: 'Custom failure while rendering cart, retrying' }])).toBe(false);
  expect(check('string')([{ name: '', message: 'String thrown while rendering cart badge' }])).toBe(false);
});

test('exception match strictness follows what is known about the recorded text', () => {
  expect(exceptionMatch('Error: Plain failure while rendering cart')).toBe('exact');
  // Shortened (over 120 characters), containing a URL that sanitization may normalize, or redacted at the start.
  expect(exceptionMatch(`Error: ${'x'.repeat(130)}`)).toBe('prefix');
  expect(exceptionMatch('Error: Failed to load https://shop.example')).toBe('prefix');
  expect(exceptionMatch('Error: Lost the saved shopping cart for [REDACTED:email]')).toBe('prefix');
  expect(exceptionMatch('[REDACTED:jwt] rejected by the checkout service')).toBe('contains');
  const partial = exceptionDraft('Error: Failed to load https://shop.example/api/cart');
  expect(partial.source).toContain('pageErrors.some(text => text.startsWith(');
  expect(partial.recording.playwright.notes.join(' ')).toContain('only checks part of it');
  expect(exceptionDraft('Error: Plain failure while rendering cart').recording.playwright.notes.join(' ')).not.toContain('only checks part of it');
});

test('exception text Playwright cannot reproduce, or that is too redacted, gets no assertion instead of a guess', () => {
  // Playwright splits "a:b" at the colon and drops the next character ("Cart failure" + "egative total").
  for (const message of ['Cart failure:negative total', 'https://shop.example/api failed to load']) {
    const { recording, source } = exceptionDraft(message);
    expect(recording.playwright.assertion, message).toBe('none');
    expect(recording.playwright.notes.join(' '), message).toContain("Playwright's pageerror event does not preserve");
    expect(source, message).not.toContain("page.on('pageerror'");
  }
  // A redaction marker before the longest clean part means the signature is not a prefix: fall back to includes.
  const redacted = exceptionDraft('Error: [REDACTED:email] could not load the saved shopping cart');
  expect(redacted.source).toContain('pageErrors.some(text => text.includes("could not load the saved shopping cart"))');
  expect(exceptionCheck(redacted.source)([{ name: 'Error', message: 'bob@example.com could not load the saved shopping cart' }])).toBe(true);
  // Objects are reported by class name only ("Object"), which is too short to assert on.
  expect(exceptionDraft('Object').recording.playwright.assertion).toBe('none');
});

test('hostile page-derived values cannot break out of generated source or Markdown', () => {
  const hostile = 'x"); require("child_process").exec("calc"); ("\n// \u2028*/`${1}`';
  const input = sampleInput({
    events: [
      event('navigation', 0, { url: 'https://shop.example/cart?q=%22%29%3B' }),
      event('click', 100, { selector: { ...checkout, value: hostile }, element: { tag: 'button', text: hostile } }),
      event('input', 200, { selector: { kind: 'css', value: `[name="${hostile}"]`, confidence: 'fallback' }, value: hostile }),
    ],
    review: { ...sampleInput().review, title: hostile, actual: hostile, expected: `![img](https://evil.example/x.png) <script>alert(1)</script>`, failureEvidenceId: null },
  });
  const recording = buildRecording(input);
  const source = generatePlaywright(recording);
  expect(syntaxErrors(source)).toEqual([]);
  expect(source).not.toMatch(/[\u2028\u2029]/);
  // The hostile text may appear inside comments and string literals, but must never become code: no call
  // expression in the parsed draft may reference it.
  const file = ts.createSourceFile('draft.ts', source, ts.ScriptTarget.ES2022, true);
  const identifiers = new Set<string>();
  const visit = (node: ts.Node) => { if (ts.isIdentifier(node)) identifiers.add(node.text); ts.forEachChild(node, visit); };
  visit(file);
  expect(identifiers.has('require')).toBe(false);
  expect(identifiers.has('exec')).toBe(false);

  const markdown = generateMarkdown(recording);
  expect(markdown).not.toMatch(/!\[img\]\(|<script>/);
  expect(markdown).toContain('&lt;script&gt;');
});

test('Markdown report: unverified banner, evidence, steps, configuration, and screenshot disclosure', () => {
  const markdown = generateMarkdown(buildRecording(sampleInput({
    screenshot: { fileName: 'bugreel-11111111-screenshot.png', mimeType: 'image/png', width: 800, height: 600, byteLength: 1234, capturedAt: at(5000), pixelsRedacted: false },
  })));
  expect(markdown).toMatch(/^# Checkout fails with a coupon/);
  expect(markdown).toContain('**Unverified BugReel recording.**');
  expect(markdown).toContain('| **Failure signature** | POST | `https://shop.example/api/checkout` | HTTP 500 Internal Server Error |');
  expect(markdown).toContain('1. Open /cart');
  expect(markdown).toContain('value placeholder `BUGREEL_VALUE_1`');
  expect(markdown).toContain('Screenshot pixels are not redacted.');
  expect(markdown).toContain('## Required configuration');
  expect(markdown).not.toMatch(/reproduction confirmed|bug reproduced/i);
});
