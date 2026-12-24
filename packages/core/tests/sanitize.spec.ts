import { test, expect } from '@playwright/test';
import { looksSecret, redactText, sanitizeUrl } from '../src/index';

test('URL credentials and sensitive query values are redacted while ordinary parameters are kept', () => {
  expect(sanitizeUrl('https://user:pass@shop.example/cart?page=2&q=shoes&token=abc123&session_id=xyz').url)
    .toBe('https://shop.example/cart?page=2&q=shoes&token=REDACTED&session_id=REDACTED');
  expect(sanitizeUrl('https://shop.example/cart?page=2').redacted).toBe(false);
});

test('secret-looking values are redacted regardless of the parameter name', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl';
  const result = sanitizeUrl(`https://shop.example/a?x=${jwt}&y=alice%40example.com&z=4111111111111111&w=Ab3dEf7hIj0lMn4pQr8tUv2x`);
  expect(result.url).toBe('https://shop.example/a?x=REDACTED&y=REDACTED&z=REDACTED&w=REDACTED');
  expect(looksSecret('hello')).toBe(false);
  expect(looksSecret('123e4567-e89b-42d3-a456-426614174000')).toBe(false);
});

test('fragments: OAuth-style parameters and opaque tokens are redacted, SPA routes are preserved', () => {
  expect(sanitizeUrl('https://app.example/callback#access_token=abc&state=xyz&view=list').url).toBe('https://app.example/callback#access_token=REDACTED&state=REDACTED&view=list');
  expect(sanitizeUrl('https://app.example/#/orders/42?tab=items').url).toBe('https://app.example/#/orders/42?tab=items');
  expect(sanitizeUrl('https://app.example/#section-2').url).toBe('https://app.example/#section-2');
  expect(sanitizeUrl('https://app.example/#Zk9x2mQ7rT4vW8yB1nC5dF3gH6jK0lP').url).toBe('https://app.example/#REDACTED');
});

test('token-like path segments are redacted; UUIDs and asset file names are not', () => {
  expect(sanitizeUrl('https://app.example/reset/Zk9x2mQ7rT4vW8yB1nC5dF3gH6jK0lPq/confirm').url).toBe('https://app.example/reset/REDACTED/confirm');
  expect(sanitizeUrl('https://app.example/orders/123e4567-e89b-42d3-a456-426614174000').redacted).toBe(false);
  expect(sanitizeUrl('https://app.example/static/page-4f9a2b1c3d4e5f6a7b8c9d0e1f2a3b4c.js').redacted).toBe(false);
});

test('non-web and malformed URLs are omitted entirely', () => {
  expect(sanitizeUrl('data:text/html,<script>alert(1)</script>').url).toBe('data:[omitted]');
  expect(sanitizeUrl('not a url').url).toBe('[invalid URL omitted]');
});

test('diagnostic text redaction covers tokens, key-value secrets, emails, card numbers, and embedded URLs', () => {
  const text = redactText('Failed for alice@example.com: Authorization: Bearer abcdefghijklmnop password=hunter2 card 4111 1111 1111 1111 at https://api.example/v1?api_key=XYZ123 token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig');
  expect(text).not.toMatch(/alice@example\.com|abcdefghijklmnop|hunter2|4111 1111|XYZ123|eyJhbGci/);
  expect(text).toContain('[REDACTED:email]');
  expect(text).toContain('https://api.example/v1?api_key=REDACTED');
  expect(redactText('Checkout failed: ORDER_SUBMISSION_FAILED')).toBe('Checkout failed: ORDER_SUBMISSION_FAILED');
});

test('redacted text is bounded and control characters are removed', () => {
  expect(redactText('x'.repeat(5000), 100)).toHaveLength(100);
  expect(redactText('a\u0000b\u001bc')).toBe('a b c');
});

test('parameters named after contact, code, expiry, birth, or salary details are redacted; similar words are not', () => {
  expect(sanitizeUrl('https://shop.example/a?tel=1&home_tel=2&pin=3&expiry=4&exp_month=5&birthday=6&dob=7&salary=8').url)
    .toBe('https://shop.example/a?tel=REDACTED&home_tel=REDACTED&pin=REDACTED&expiry=REDACTED&exp_month=REDACTED&birthday=REDACTED&dob=REDACTED&salary=REDACTED');
  expect(sanitizeUrl('https://shop.example/a?hotel=1&spinner=2&pinned=3&export=4&experiment=5').redacted).toBe(false);
});

test('hideValues hides every query value and the fragment, keeps names, order, and path, and is off by default', () => {
  const hide = (url: string) => sanitizeUrl(url, { hideValues: true });
  expect(hide('https://shop.example/results?q=john+doe&page=2&empty=&q=x=y#top')).toEqual({ url: 'https://shop.example/results?q=REDACTED&page=REDACTED&empty=&q=REDACTED#REDACTED', redacted: true });
  expect(hide('https://shop.example/results?tom&q=a&jerry').url).toBe('https://shop.example/results?REDACTED&q=REDACTED&REDACTED');
  for (const fragment of ['/find/john?tab=1', '!/find', 'q=john', 'john']) expect(hide(`https://shop.example/#${fragment}`).url).toBe('https://shop.example/#REDACTED');
  expect(hide('https://shop.example/find/john')).toEqual({ url: 'https://shop.example/find/john', redacted: false });
  for (const url of ['https://shop.example/results?q=john+doe&flag#/find/john?tab=1', 'https://shop.example/a?token=abc&b=2#q=x', 'https://shop.example/#top']) {
    expect(sanitizeUrl(url, {})).toEqual(sanitizeUrl(url));
    expect(sanitizeUrl(url, { hideValues: false })).toEqual(sanitizeUrl(url));
  }
  expect(sanitizeUrl('https://shop.example/results?q=john+doe&flag#/find/john?tab=1')).toEqual({ url: 'https://shop.example/results?q=john+doe&flag#/find/john?tab=1', redacted: false });
});

test('hideValues applies to addresses inside text, up to the end of the query', () => {
  const text = "Failed (https://shop.example/find?q=john%20o'hara) for 'https://shop.example/app.js' at https://shop.example/a(b?";
  expect(redactText(text, undefined, { hideValues: true })).toBe("Failed (https://shop.example/find?q=REDACTED for 'https://shop.example/app.js' at https://shop.example/a(b");
  expect(redactText(text)).toBe("Failed (https://shop.example/find?q=john%20o'hara) for 'https://shop.example/app.js' at https://shop.example/a(b");
});
