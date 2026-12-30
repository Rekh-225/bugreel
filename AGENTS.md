# BugReel

## Runtime and scope

Local-only Next.js application on http://127.0.0.1:3000. Node 22 and npm are available on the development machine. Recording launches a visible Playwright Chromium browser. Keep the application on port 3000; the target and control-origin checks intentionally use that fixed origin. Recording targets are restricted to loopback http origins (127.0.0.1/localhost); the Demo Store remains the default and the presentation path. Do not add remote targets, cloud deployment, or authentication to this MVP. The explicitly approved exception to local-only processing is an optional, consent-based Devin handoff; recording and reproduction remain local.

## Commands

- Install locked dependencies: `npm ci`
- Install the browser: `npx playwright install chromium`
- Development: `npm run dev`
- Type checking: `npm run typecheck`
- Production build: `npm run build`
- Presentation server: `npm run start`
- Verification: `npm test`
- Visual snapshots: `npm test -- tests/ui.spec.ts --update-snapshots` after reviewing intentional UI changes. Current pixel baselines are Windows-specific and are compared only on Windows. Functional UI and responsive checks still run on every platform.

Playwright's main test configuration starts the app with the test-only local CDP port 9333. Stop a normal development/presentation server before running the full suite so the test runner can start its own test-enabled server. If reusing a server, it must have `BUGREEL_TEST_CDP_PORT=9333`. This lets workflow tests drive the actual separate recording browser through the dashboard. Do not enable that port for the final presentation server.

Set `BUGREEL_TEST_PRODUCTION=1` when running tests to have Playwright start the production build instead of the development server. Set `BUGREEL_REPLAY_HEADLESS=1` on the application server only if visible replay is unavailable. Recording remains visible.

## Chrome extension and shared core

`apps/extension` is a Manifest V3 extension (module service worker, bundled capture script, React side panel) and `packages/core` holds browser-compatible logic shared with the app: model types, `normalizeEvents` (app; existing step output is frozen) and `normalizeCapture` (extension), source escaping and locators, URL/text redaction, the schema v1 recording (`schema/bugreel-recording-v1.schema.json` mirrored by `validateRecording`), and the Markdown and Playwright generators. Nothing in `packages/core` may import Node modules; `src/lib/generation.ts` keeps `node:crypto` and must keep producing byte-identical output for the app.

- Build: `npm run ext:build` (to `apps/extension/dist`, gitignored); ZIP: `npm run ext:package` (to `apps/extension/release`, gitignored); type check: `npm run typecheck` covers both projects.
- Tests: `npm run test:extension` builds first and runs `playwright.extension.config.ts` (core unit tests plus persistent-context extension tests, headless with `channel: 'chromium'`; set `BUGREEL_EXTENSION_HEADED=1` to watch). These do not need the Next.js server and can run while it is up.
- Regenerate `docs/extension/examples` with `npm run ext:examples` after intentional export changes, and `docs/extension/store/*.png` with `npm run ext:store-shots` (page 880 px + panel 400 px, composed to 1280x800). For design review of every panel state at side-panel width in light and dark, run `BUGREEL_UX_SHOTS=1 npx playwright test -c playwright.extension.config.ts apps/extension/tests/ux-screens.spec.ts` (writes `test-results/ux/`).
- Side panel UI: narrow-first, OS light/dark via CSS variables in `styles.css`, inline SVG icons in `ui.tsx` (no remote assets). Chrome's default extension-page stylesheet sets `body` to 75 % — keep the explicit `body` font rule (the onboarding test asserts ≥13 px). The panel says "Main error" while exported files say "failure signature"; `panel-a11y.spec.ts` measures contrast and focus; the review hands a pending edit to the service worker on close. The live counts sentence (`data-testid="live-counts"`) is a screen-reader summary that tests match textually; keep its wording. `npm run ext:demo` serves the synthetic demo site (port 4180) used by the manual test plan and reviewers.
- Capture privacy invariants: the value policy (`sensitivity()` plus the per-session `recordValues` flag) is decided from element metadata before `element.value` is touched; password/sensitive/not-recorded fields are never read, compared, hashed, or cached; a field once identified as password/sensitive stays protected for the document's recording (type toggles included); nothing is read after Stop or once the page has acknowledged Pause (the panel shows *Pausing…* until the capture script's `state` acknowledgement arrives). `apps/extension/tests/privacy.spec.ts` enforces this with value getters installed **inside the capture world** (`trapCaptureReads`/`captureReads` in `tests/fixtures/extension.ts`) plus positive controls — page-world traps cannot observe isolated-world reads. Keep it passing.
- Uncaught-exception drafts rebuild `error.name + ': ' + error.message` from `pageerror` and require an exact first line when the recorded text is complete; `startsWith` is only for partial text (`includes` when the known part is not the start of the recorded text). Drafts bound the failure check with `FAILURE_TIMEOUT`; text whose first `:` is not followed by a space gets no assertion (`exceptionTextReplayable`).
- `putReview` writes only while its session exists, so delayed saves cannot recreate orphans.
- Scope invariants: console, exception, and network evidence is stored only for the selected tab's main frame (execution-context→frame map persisted in `chrome.storage.session`; `Network.requestWillBeSent.frameId` check); unattributable evidence is counted as `outOfScope`, never stored. Coordination state never holds raw URLs, only sanitized URLs plus salted SHA-256 digests. While typed text is off, addresses the page creates and evidence addresses lose query values and fragments; the start address and navigation steps to user-opened addresses keep theirs, while the page address stored with each step is always masked; uncertain counts as the page's.
- Generated network assertions match origin + pathname + method (+ status) and start observing right before the triggering step; redacted URL placeholders never become executable; console signatures use the recorded `consoleType`.
- Real desktop Google Chrome (toolbar icon, side panel) has not been manually verified; `docs/extension/MANUAL_TEST_PLAN.md` tracks that status. Google Chrome ignores `--load-extension`; only Playwright's Chromium honours it.
- Permissions are exactly `debugger`, `storage`, `sidePanel`. The capture script is injected through CDP into a dedicated isolated world; do not add host permissions, `activeTab`, `scripting`, content scripts, or web-accessible resources without updating the README, PRIVACY.md, and the packaging test.
- The extension must never block page traffic, read bodies/headers/cookies, record password values, run exported drafts, or label a draft as verified/reproduced. Recording gaps (pause) mark the draft `test.fixme`; omitted values become `BUGREEL_VALUE_n` placeholders.
- Side panel tests open `sidepanel.html?tab=<tabId>` because Playwright cannot click the toolbar; keep that query parameter working. Keep the `data-testid` attributes in the panel and fixture pages stable.

## Product invariants

- Only successfully applied SAVE20 makes checkout return HTTP 500 with DISCOUNT_CHECKOUT_FAILURE. Typed-but-unapplied SAVE20 and normal checkout succeed.
- Capture HTTP errors with response listeners separately from transport request failures.
- Capture the failure screenshot after the checkout error is visible.
- Normalize typing and submissions before deterministic generation.
- Execute the exact displayed/downloadable test; verify its source hash before launch.
- REPRODUCTION CONFIRMED requires a passing test and matching HTTP, code, and visible-error evidence.
- NOT REPRODUCED requires a completed scenario whose only test failure is the explicit signature mismatch assertion, and a recording with no relevant missed steps.
- INCOMPLETE RECORDING replaces NOT REPRODUCED when `session.missedSteps` has an entry (for local targets, one up to the recorded failure) or is absent (older recordings). It never replaces a confirmation. Every interaction the local recorder sees but cannot replay must call `miss()`; never drop one silently. Descriptions must not contain typed text.
- Browser, selector, timeout, worker, or infrastructure failures are REPLAY ERROR, never confirmation.
- The generated test characterizes the existing failure; a passing reproduction test does not mean the application bug is fixed.
- Local (non-Demo Store) targets: the first HTTP 5xx response during recording is the failure signature; confirmation requires the replay to observe the same status and code from the same method and path. Visible-error evidence is required only for the Demo Store.

## Storage and testing

Completed reports and generated artifacts are saved under gitignored `.bugreel/`. Never commit captured data. Active browser handles live in a process-global server-side manager. One recording or replay runs at a time. Finalized sessions survive server restarts.

The test suite covers healthy/failing checkout, normalization, code generation and real CLI execution, diagnostic capture, complete positive/negative UI workflows, actual selector-error replay, and responsive/visual checks. Demo Store controls use stable data-testid selectors. Keep those selectors intact when polishing the interface.

## Optional agent handoff

Reports with generated tests provide a deterministic Markdown agent packet for copy/download. The packet includes the exact test and current repository context, but not screenshot image bytes, local uncommitted changes, or API credentials. It explicitly distinguishes the commit at handoff time from the unrecorded commit at capture time.

One-click Send to Devin uses the official v3 session API. To enable it, the user must configure `DEVIN_API_KEY` (a service-user API key) and `DEVIN_ORG_ID` in the server environment or an untracked `.env.local`, then restart the server. Optional `DEVIN_MAX_ACU_LIMIT` defaults to 10 and must be an integer between 1 and 100. Never use NEXT_PUBLIC variables for these credentials, commit them, or ask the user to paste them in chat. No credentials are required for copying/downloading the packet.

Sending requires a confirmed reproduction, explicit per-submission consent, the exact reviewed packet hash, and the displayed ACU limit. A sent/pending/uncertain submission must not be automatically retried. A timeout can mean a cloud session already exists. Requests are serialized with local browser tasks to protect persisted session state.

The agent must work on a separate experimental fix branch and must not merge or change main: the Demo Store bug is intentional and must remain available for presentations. A correct fix also needs a healthy-checkout test; a failure-signature mismatch by itself does not prove correctness.

Handoff tests use fake credentials and mocked transports/browser routes. They do not create real Devin sessions. Live API verification requires separate user approval to send evidence and consume account credits.

## README artwork

Keep `README.md` short and move detail to `docs/GUIDE.md`, which holds the full list of supported and missed actions.

The README architecture image is `docs/architecture.png`, rendered from the editable `docs/architecture.svg`. Keep both in sync. Use the local HTML wrapper `docs/architecture-preview.html` with Playwright's screenshot CLI, a 1440x1000 viewport, and a bounded timeout when regenerating the PNG. Do not publish private `.bugreel/` session artifacts as documentation assets.

## Continuous integration

The GitHub Actions workflow at `.github/workflows/ci.yml` runs `npm run typecheck`, `npm run build`, and `BUGREEL_TEST_PRODUCTION=1 npm test` under `xvfb-run` on ubuntu-latest, so recording and replay browsers run headed. Pixel snapshot comparisons are skipped there because the committed baselines are Windows-only; functional UI and responsive checks still run. On failure, artifacts from `test-results/` (and `playwright-report/` if present) are uploaded for 7 days.

## Demo recording

The README demo (`docs/demo.gif`, full-quality `docs/demo.mp4`) is regenerated by two npm scripts and requires a full-featured ffmpeg (Windows: `winget install --id Gyan.FFmpeg -e`; or set `FFMPEG` to a binary). Stop any server on port 3000 first, then run `npm run build`, `npm run demo:record`, and `npm run demo:encode`.

`demo:record` starts the production server with the test-only CDP port 9333 and records the dashboard only via Playwright `recordVideo` — a visible recording browser opens; do not touch it. It captures two segments (the long replay wait is polled off-camera), writes absolute paths to `docs/demo-raw/segments.json`, and runs a real session saved under `.bugreel/` like any other. `demo:encode` concatenates the segments and produces the mp4 (libx264) and the GIF (two-pass palette, retried at lower fps/width if over 6 MB). Raw segments and verification stills under `docs/demo-raw/` are gitignored.
