import http from 'node:http';
import type { AddressInfo } from 'node:net';

// Deterministic local fixture site. The same server is reachable as two different origins:
// http://127.0.0.1:<port> (the recorded site) and http://localhost:<port> (a "different site").

const page = (title: string, body: string, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui;margin:24px}main>*{display:block;margin:6px 0}iframe{height:60px}</style></head>
<body><main>${body}</main><script>${script}</script></body></html>`;

function appPage(crossOrigin: string) {
  return page('Fixture Shop', `
<h1 id="heading">Fixture Shop</h1>
<label for="name">Full name</label><input id="name" name="fullName">
<label for="coupon">Coupon code</label><input id="coupon" name="coupon">
<label for="pw">Password</label><input id="pw" type="password" name="password">
<label for="email">Email</label><input id="email" type="email">
<label for="size">Size</label><select id="size"><option value="s">Small</option><option value="m">Medium</option></select>
<label><input type="checkbox" id="terms"> Accept terms</label>
<button data-testid="checkout">Checkout</button>
<button id="throw">Throw error</button>
<button id="missing">Load missing</button>
<button id="reset">Break connection</button>
<button id="log">Log problem</button>
<button id="assert">Assert</button>
<button id="cross-fetch">Fetch other origin</button>
<a href="/second.html">Go to second page</a>
<button id="spa">Open settings view</button>
<a id="cross" href="${crossOrigin}/second.html">Leave site</a>
<form id="search-form"><input name="query" aria-label="Query"><button type="submit">Search</button></form>
<div contenteditable="true" aria-label="Notes" style="border:1px solid #999;min-height:20px"></div>
<input type="file" aria-label="Attachment">
<iframe src="/frame.html" title="Embedded frame"></iframe>
<p id="result" role="status"></p>`, `
const result = document.getElementById('result');
document.querySelector('[data-testid="checkout"]').addEventListener('click', async () => {
  const response = await fetch('/api/fail', { method: 'POST' });
  console.error('Checkout failed: ORDER_SUBMISSION_FAILED for user test@example.com');
  result.textContent = 'Checkout failed (' + response.status + ')';
});
document.getElementById('throw').addEventListener('click', () => { setTimeout(() => { throw new Error('Fixture exception while rendering cart'); }, 0); });
document.getElementById('missing').addEventListener('click', () => fetch('/api/missing'));
document.getElementById('reset').addEventListener('click', () => fetch('/api/reset').catch(() => {}));
document.getElementById('log').addEventListener('click', () => console.error('Problem logged with token=supersecretvalue123'));
document.getElementById('assert').addEventListener('click', () => console.assert(false, 'Cart total must stay positive after discount'));
document.getElementById('cross-fetch').addEventListener('click', () => fetch('${crossOrigin}/api/missing', { mode: 'no-cors' }));
document.getElementById('spa').addEventListener('click', () => { history.pushState({}, '', '/app/settings'); result.textContent = 'Settings view'; });
document.getElementById('search-form').addEventListener('submit', event => { event.preventDefault(); result.textContent = 'Searched'; });
if (location.pathname === '/app/settings') result.textContent = 'Settings view';
`);
}

// Privacy fields. Value reads are detected by traps the tests install inside the capture world
// (trapCaptureReads); traps defined here, in the page's own world, could not see the capture script's reads.
// "Unlock word" is a password field whose name and label match no sensitive-name heuristic; "Show" reveals it.
const privacyPage = page('Privacy fixture', `
<h1>Privacy fixture</h1>
<label for="pw">Password</label><input id="pw" type="password">
<label for="email">Email</label><input id="email" type="email">
<label for="trapped">Trapped text</label><input id="trapped" type="text">
<label for="notes">Notes</label><input id="notes" type="text">
<label for="ssn">Social security number</label><input id="ssn" type="text">
<label for="unlock">Unlock word</label><input id="unlock" type="password" name="unlock">
<button id="reveal">Show</button>
<button id="noop">Do nothing</button>
<p id="result" role="status"></p>`, `
document.getElementById('reveal').addEventListener('click', () => {
  const field = document.getElementById('unlock');
  field.type = field.type === 'password' ? 'text' : 'password';
});
`);

// Editable regions that have no authored name, inside or next to elements that do get clicked. The page copies the typed
// text the way real editors do: into a non-editable chip inside the editor, an ARIA text box, and (like React) the
// textarea's own text node. "Summary" is the editor whose author did name it.
const editorPage = page('Editor fixture', `
<h1>Editor fixture</h1>
<div id="card" tabindex="0" style="padding:20px;border:1px solid"><b id="card-title">Comments</b>
  <div id="editor" contenteditable="true" style="border:1px solid;min-height:30px"><p id="line"><br></p><p contenteditable="false"><button id="chip"></button></p></div>
</div>
<div id="plain" style="padding:20px;border:1px solid"><div id="plaintext" contenteditable="plaintext-only" style="min-height:20px;border:1px solid"></div></div>
<div id="summary" contenteditable title="Summary" style="min-height:20px;border:1px solid"></div>
<label>Message <textarea id="message"></textarea></label>
<div id="aria-box" role="textbox" tabindex="0" style="min-height:20px;border:1px solid"></div>
<button id="publish" aria-labelledby="editor">Publish</button>
<shadow-editor></shadow-editor>
<p id="result" role="status"></p>`, `
customElements.define('shadow-editor', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<div contenteditable="true" style="min-height:20px;border:1px solid"></div>'; } });
const line = document.getElementById('line'), message = document.getElementById('message');
document.getElementById('editor').addEventListener('input', () => { for (const id of ['chip', 'aria-box']) document.getElementById(id).textContent = line.textContent; });
message.addEventListener('input', () => { message.defaultValue = message.value; });
`);

// Plain text inputs that only their label identifies: no telling type, autocomplete, name, or id.
export const LABELLED_FIELDS = ['Phone', 'E-mail address', 'Verification code', 'Six digit code we sent you', 'Card holder', 'Expiry', 'Home address', 'Full name', 'Passenger name'];
const fieldsPage = page('Labelled fields', `<h1>Labelled fields</h1>${LABELLED_FIELDS.map((label, index) => `<label>${label} <input id="f${index}"></label>`).join('')}`);

// Pages that put typed text into addresses: a GET form, a live search (replaceState), and a failing lookup whose request,
// console message, and exception all carry the text.
const addressPage = page('Addresses', `
<h1>Addresses</h1>
<form action="/results"><input type="hidden" name="page" value="1"><label>Patient <input name="q"></label><button>Search</button></form>
<label>Filter <input id="filter"></label>
<label>Lookup <input id="lookup"></label><button id="find">Find</button>
<a href="/second.html">Second page</a>
<p id="result" role="status"></p>`, `
document.getElementById('filter').addEventListener('input', event => history.replaceState({}, '', '/address.html?sort=name&filter=' + encodeURIComponent(event.target.value) + '#' + encodeURIComponent(event.target.value)));
document.getElementById('find').addEventListener('click', async () => {
  const response = await fetch('/api/fail?limit=5&q=' + encodeURIComponent(document.getElementById('lookup').value));
  console.error('Lookup failed (' + response.url + ')');
  document.getElementById('result').textContent = 'Lookup failed';
  setTimeout(() => { throw new Error('No data from ' + response.url); }, 0);
});
`);
const resultsPage = page('Results', '<h1>Results</h1><button id="export">Export</button><p id="result"></p>', "document.getElementById('export').addEventListener('click', async () => { await fetch('/api/fail' + location.search, { method: 'POST' }); document.getElementById('result').textContent = 'Export failed'; });");

// A page where an unrelated origin fails with the same path, method, and status as the recorded site, both on
// load (a decoy that fires before any step) and, with ?only=decoy, instead of the recorded site. With ?only=fixed the
// recorded endpoint returns 200, and with ?only=nothing Checkout sends no request.
const decoyPage = (crossOrigin: string) => page('Decoy', `
<h1>Decoy</h1>
<button id="checkout">Checkout</button>
<button id="reset">Break connection</button>
<p id="result" role="status"></p>`, `
const only = new URLSearchParams(location.search).get('only');
const target = only === 'decoy' ? '${crossOrigin}' : '';
fetch('${crossOrigin}/api/fail', { method: 'POST', mode: 'no-cors' }).catch(() => {});
fetch('${crossOrigin}/api/reset', { mode: 'no-cors' }).catch(() => {});
document.getElementById('checkout').addEventListener('click', async () => {
  if (only !== 'nothing') await fetch(target + '/api/fail' + (only === 'fixed' ? '?fixed=1' : ''), { method: 'POST', mode: 'no-cors' }).catch(() => {});
  document.getElementById('result').textContent = 'checkout done';
});
document.getElementById('reset').addEventListener('click', async () => {
  await fetch(target + '/api/reset', { mode: 'no-cors' }).catch(() => {});
  document.getElementById('result').textContent = 'reset done';
});
`);

// Uncaught exceptions of four kinds. ?mode=healthy throws nothing; ?mode=decoy throws the same text with a different
// error type (or an Error instead of a thrown string); ?mode=extended throws the same type with a longer message that
// starts with the recorded one. Neither variant may satisfy a draft recorded on the real page.
const exceptionsPage = page('Exceptions', `
<h1>Exceptions</h1>
<button id="throw-error">Throw Error</button>
<button id="throw-type-error">Throw TypeError</button>
<button id="throw-custom">Throw custom error</button>
<button id="throw-string">Throw string</button>
<p id="result" role="status"></p>`, `
const mode = new URLSearchParams(location.search).get('mode');
class CheckoutError extends Error { constructor(message) { super(message); this.name = 'CheckoutError'; } }
const later = fn => () => { document.getElementById('result').textContent = 'clicked'; if (mode !== 'healthy') setTimeout(fn, 0); };
const decoy = mode === 'decoy';
const more = mode === 'extended' ? ' totals on another page' : '';
document.getElementById('throw-error').addEventListener('click', later(() => { throw new (decoy ? RangeError : Error)('Plain failure while rendering cart' + more); }));
document.getElementById('throw-type-error').addEventListener('click', later(() => { if (decoy) throw new Error("Cannot read properties of null (reading 'cart')"); if (more) throw new TypeError("Cannot read properties of null (reading 'cart')" + more); const cart = null; return cart.cart; }));
document.getElementById('throw-custom').addEventListener('click', later(() => { throw decoy ? new Error('Custom failure while rendering cart') : new CheckoutError('Custom failure while rendering cart' + more); }));
document.getElementById('throw-string').addEventListener('click', later(() => { throw decoy ? new Error('String thrown while rendering cart') : 'String thrown while rendering cart' + more; }));
`);

// console.error calls whose arguments are not all text. ?mode=healthy logs unrelated errors instead.
const consolePage = page('Console arguments', `
<h1>Console arguments</h1>
<button id="object">Text and object</button>
<button id="error">Error and text</button>
<button id="only">Object only</button>
<p id="result" role="status"></p>`, `
const log = (id, ...args) => document.getElementById(id).addEventListener('click', () => { console.error(...(new URLSearchParams(location.search).get('mode') === 'healthy' ? ['Unrelated', { status: 500 }] : args)); document.getElementById('result').textContent = 'logged ' + id; });
log('object', 'Saving the order failed', { status: 500, reason: 'db' }, 'after 3 attempts');
log('error', new TypeError('Cannot save the order'), 'after 3 attempts');
log('only', { status: 500, reason: 'db' }, 'while saving the order');
`);

// A search field that changes the address while typing: the path on every edit, or (?mode=query) the query after a
// 200 ms pause. "Open" fails only when the address belongs to a search.
const liveSearchPage = page('Live search', `
<h1>Live search</h1>
<label>Find <input id="find"></label><button id="open">Open</button>
<p id="result" role="status"></p>`, `
let timer;
const query = new URLSearchParams(location.search).get('mode') === 'query';
document.getElementById('find').addEventListener('input', event => {
  const text = encodeURIComponent(event.target.value);
  clearTimeout(timer);
  if (query) timer = setTimeout(() => history.replaceState({}, '', '/live-search/results?q=' + text), 200);
  else history.pushState({}, '', '/live-search/find/' + text);
});
document.getElementById('open').addEventListener('click', async () => { await fetch(location.pathname === '/live-search' ? '/api/ok' : '/api/fail'); document.getElementById('result').textContent = 'opened'; });
`);

// Navigations that take 4 s: a GET form whose answer is slow, and a page that only leaves 4 s after the click.
const slowPage = page('Slow', `
<h1>Slow</h1>
<form action="/slow-results"><label>Patient <input name="q"></label><button>Search</button></form>
<button id="noop">Do nothing</button>
<button id="later">Leave later</button>`, `
document.getElementById('later').addEventListener('click', () => setTimeout(() => { location.href = '/second.html'; }, 4000));
`);

// Steps that plain clicks and typing do not cover. The page handles Enter itself and clears the field; "Apply" fails only
// for volume 100 with colour #336699; dialog texts, defaults, and answers must never be stored.
const lostStepsPage = page('Lost steps', `
<h1>Lost steps</h1>
<label>Message <textarea id="chat"></textarea></label>
<form id="tags"><label>Tag <input id="tag"></label><label>Second <input id="second"></label><button>Save tags</button></form>
<form id="find"><label>Find <input id="query"></label><button>Search</button></form>
<form id="login"><label>Password <input id="pw" type="password"></label><label>Email <input id="email"></label><label>Case <textarea id="case" data-private></textarea></label></form>
<div id="custom" role="button" tabindex="0">Custom action</div>
<label>Volume <input id="volume" type="range" min="0" max="100" value="20"></label>
<label>Accent <input id="accent" value="#"></label>
<button id="apply">Apply</button>
<button id="delete">Delete item</button><button id="rename">Rename item</button>
<ul><li id="row">Buy milk</li></ul>
<div id="editor" contenteditable="true" style="min-height:30px;border:1px solid"></div>
<p id="result" role="status"></p>`, `
const $ = id => document.getElementById(id), done = text => { $('result').textContent = text; };
const onEnter = (id, action) => $(id).addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); action($(id).value); $(id).value = ''; } });
onEnter('chat', text => { history.pushState({}, '', '/lost-steps/sent'); fetch(text === 'hello team' ? '/api/fail' : '/api/ok', { method: 'POST' }); done('sent'); });
onEnter('tag', text => done('tag ' + text));
for (const id of ['pw', 'email', 'case']) onEnter(id, () => done(id));
$('custom').addEventListener('keydown', event => { if (event.key === 'Enter') done('custom'); });
$('find').addEventListener('submit', event => { event.preventDefault(); done('found ' + $('query').value); });
$('apply').addEventListener('click', () => { fetch($('volume').value === '100' && $('accent').value === '#336699' ? '/api/fail' : '/api/ok', { method: 'POST' }); done('applied'); });
$('delete').addEventListener('click', () => done(confirm('Delete the file of patient zebra?') ? 'deleted' : 'kept'));
$('rename').addEventListener('click', () => done('renamed ' + prompt('Rename zebra to', 'zebra default')));
$('row').addEventListener('dblclick', () => done('editing'));
`);

export type FixtureServer = { origin: string; otherOrigin: string; url: (path: string) => string; close: () => Promise<void> };

export async function startFixtureServer(): Promise<FixtureServer> {
  let port = 0;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const html = (body: string) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(body); };
    const json = (status: number, body: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (url.pathname === '/' || url.pathname === '/app.html' || url.pathname.startsWith('/app/')) return html(appPage(`http://localhost:${port}`));
    if (url.pathname === '/second.html') return html(page('Second page', '<h1>Second page</h1><button id="second-action">Continue</button><button id="second-error">Second error</button><a href="/app.html">Back to shop</a><p id="result"></p>', "document.getElementById('second-action').addEventListener('click', () => { document.getElementById('result').textContent = 'Continued'; }); document.getElementById('second-error').addEventListener('click', () => console.error('Second page error'));"));
    if (url.pathname === '/privacy.html') return html(privacyPage);
    if (url.pathname === '/editor.html') return html(editorPage);
    if (url.pathname === '/fields.html') return html(fieldsPage);
    if (url.pathname === '/address.html') return html(addressPage);
    if (url.pathname === '/results') return html(resultsPage);
    if (url.pathname.startsWith('/lost-steps')) return html(lostStepsPage);
    if (url.pathname === '/slow.html') return html(slowPage);
    if (url.pathname === '/slow-results') { setTimeout(() => html(resultsPage), 4000); return; }
    if (url.pathname === '/decoy.html') return html(decoyPage(`http://localhost:${port}`));
    if (url.pathname === '/exceptions.html') return html(exceptionsPage);
    if (url.pathname.startsWith('/live-search')) return html(liveSearchPage);
    if (url.pathname === '/console.html') return html(consolePage);
    if (url.pathname === '/frame.html') return html(page('Frame', '<button id="in-frame">Inside frame</button><button id="frame-error">Frame error</button><button id="frame-throw">Frame throw</button><button id="frame-fetch">Frame fetch</button>', `
document.getElementById('frame-error').addEventListener('click', () => console.error('FRAME_ONLY_ERROR from the embedded frame'));
document.getElementById('frame-throw').addEventListener('click', () => { setTimeout(() => { throw new Error('FRAME_ONLY_EXCEPTION'); }, 0); });
document.getElementById('frame-fetch').addEventListener('click', () => fetch('/api/missing?from=frame'));`));
    if (url.pathname === '/redirect') { response.writeHead(302, { location: '/second.html' }); return response.end(); }
    if (url.pathname === '/api/ok') return json(200, { ok: true });
    if (url.pathname === '/api/fail') return url.searchParams.has('fixed') ? json(200, { ok: true }) : json(500, { code: 'ORDER_SUBMISSION_FAILED' });
    if (url.pathname === '/api/missing') return json(404, { error: 'not found' });
    if (url.pathname === '/api/reset') { request.socket.destroy(); return; }
    json(404, { error: 'not found' });
  });
  // A fixed port (BUGREEL_FIXTURE_PORT) keeps URLs stable when regenerating the documentation examples.
  await new Promise<void>(resolve => server.listen(Number(process.env.BUGREEL_FIXTURE_PORT) || 0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  // localhost must resolve to the same listener; bind IPv6 loopback too when available.
  const v6 = http.createServer((request, response) => server.emit('request', request, response));
  await new Promise<void>(resolve => { v6.once('error', () => resolve()); v6.listen(port, '::1', resolve); });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin, otherOrigin: `http://localhost:${port}`, url: path => `${origin}${path}`,
    close: () => Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => v6.listening ? v6.close(() => resolve()) : resolve())]).then(() => undefined),
  };
}
