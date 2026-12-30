<div align="center">
  <img src="src/app/icon.svg" width="72" height="72" alt="BugReel logo" />
  <h1>BugReel</h1>
  <p><strong>Record a browser bug once. Get a test that reproduces it.</strong></p>
  <p>BugReel turns a real browser session into diagnostic evidence, a readable report, and an executable Playwright test, entirely on your own machine.</p>
  <p>
    <a href="https://github.com/Rekh-225/bugreel/actions/workflows/ci.yml"><img src="https://github.com/Rekh-225/bugreel/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status" /></a>
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5.9" />
    <img src="https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white" alt="Next.js 16" />
    <img src="https://img.shields.io/badge/Playwright-1.63-2EAD33?logo=playwright&logoColor=white" alt="Playwright 1.63" />
    <img src="https://img.shields.io/badge/Chrome_extension-Manifest_V3-4285F4?logo=googlechrome&logoColor=white" alt="Chrome extension, Manifest V3" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green.svg" alt="License: MIT" /></a>
  </p>
  <p>
    <a href="#how-it-works">How it works</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#chrome-extension">Chrome extension</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="docs/GUIDE.md">User guide</a>
  </p>
</div>

![BugReel records a checkout failure, generates a Playwright test, and confirms the reproduction in a fresh browser](docs/demo.gif)

<p align="center"><a href="docs/demo.mp4">Watch the full-quality video</a></p>

## Overview

A screen recording shows what happened. It cannot be run, and it rarely includes the failed request or console error behind the problem.

BugReel captures the session as structured data. It records the steps, console errors, failed requests, and a screenshot, then generates a Playwright test from them. The test runs in a fresh browser, and BugReel reports whether the same failure appeared again.

| | |
| --- | --- |
| **Capture** | Steps, navigation, console errors, exceptions, network failures, and screenshots, collected as one timeline. |
| **Generate** | A readable report and a Playwright test built by deterministic rules. The same recording always produces the same test. |
| **Reproduce** | The exact test shown in the report runs in an isolated browser and returns one of four clear results. |
| **Hand off** | A complete packet for a developer or coding agent, with an optional direct connection to Devin. |

## How it works

```mermaid
flowchart LR
    A[Reproduce the bug] --> B[Capture steps<br/>and diagnostics]
    B --> C[Normalize into<br/>clear actions]
    C --> D[Generate report<br/>and Playwright test]
    D --> E[Run in a<br/>fresh browser]
    E --> F{Same failure?}
    F -->|Yes| G[Reproduction confirmed]
    F -->|No| H{Every step replayed?}
    F -->|Could not finish| K[Replay error]
    H -->|Yes| I[Not reproduced]
    H -->|No| J[Incomplete recording]
```

A result is only useful if it can be trusted, so BugReel keeps four outcomes separate:

| Result | Meaning |
| --- | --- |
| **Reproduction confirmed** | The test passed and observed the recorded failure again, matched by request, status, and error code. |
| **Not reproduced** | Every recorded step ran, with no known gaps, and the failure did not appear. |
| **Incomplete recording** | The failure did not appear, but some actions could not be replayed. The report lists each one. |
| **Replay error** | A browser, selector, or timeout problem prevented a conclusion. |

The generated test passes while the bug is present, which makes it a precise record of the failure for whoever fixes it.

## Architecture

BugReel has two ways to capture a bug, built on one shared TypeScript core.

![BugReel architecture: a Chrome extension and a local application share a portable core for normalization, selectors, redaction, and schema validation; the local application replays the generated test and classifies the result; an optional handoff connects to Devin](docs/architecture.png)

- **Shared core** (`packages/core`) holds the data model, normalization, selector generation, source escaping, redaction, and the versioned recording schema. It has no Node.js dependencies, so the same code runs in the browser and on the server.
- **Local application** (`src`) controls a visible Chromium browser through Playwright, generates the test, runs it in a separate process, and classifies the result.
- **Chrome extension** (`apps/extension`) records a tab in the user's own browser and exports the evidence.

### Engineering highlights

| Area | Approach |
| --- | --- |
| **Deterministic generation** | Reports and tests come from templates and typed data. No language model is involved in capture or generation. |
| **Execution integrity** | The test is verified against its SHA-256 hash and regenerated from the session before every run, so the test on screen is the test that runs. |
| **Safe code generation** | Page text is treated as untrusted. It is escaped before it enters a test, and extension drafts also reveal invisible Unicode characters, so recorded content cannot alter the generated source. |
| **Privacy before capture** | The extension decides from a field's metadata whether its value may be read. Password fields and fields identified as sensitive are never read. |
| **Isolated capture** | The extension's capture script runs in its own JavaScript world and reports through a validated, per-session channel. |
| **Resilient recording** | Extension events are saved as they arrive and processed in order. Recording continues when Chrome restarts the background worker. |
| **Versioned format** | Recordings follow a published [JSON Schema](packages/core/schema/bugreel-recording-v1.schema.json), mirrored by a TypeScript validator. |

### Technology

| Layer | Stack |
| --- | --- |
| Application | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Automation | Playwright and Playwright Test |
| Extension | Manifest V3, Chrome DevTools Protocol, React side panel, IndexedDB, Vite |
| Quality | Playwright suites for the app, core, and extension, run by GitHub Actions |

## Chrome extension

**BugReel Recorder** captures a bug in the tab where it happened. Choose a tab, reproduce the problem, review the evidence, and export.

| Record | Review |
| --- | --- |
| ![Recording view with live steps, console, and network counts](docs/extension/store/4-recording.png) | ![Review view with the bug description and captured steps](docs/extension/store/5-review.png) |

- Exports a Markdown report, a versioned JSON recording, a screenshot, and an editable Playwright draft.
- Leaves typed text out unless it is turned on for a session.
- Requests no host permissions and sends nothing over the network.
- Follows the system theme, with keyboard and screen-reader support.

See the [extension documentation](apps/extension/README.md), [example exports](docs/extension/examples), and [privacy details](docs/extension/PRIVACY.md).

## Quick start

**Requirements:** Node.js 22, npm, and a desktop environment.

### Local application

```bash
git clone https://github.com/Rekh-225/bugreel.git
cd bugreel
npm ci
npx playwright install chromium
npm run build
npm run start
```

Open **http://127.0.0.1:3000** and select **Record Demo Store**. The bundled store has a deliberate checkout bug, so you can try the full workflow right away:

1. In the browser that opens, add the product to the cart and apply the code `SAVE20`.
2. Select **Checkout** and wait for the error.
3. Return to BugReel and select **Stop & Generate Report**.
4. Select **Run Reproduction** and watch the test confirm the failure.

To record your own app, enter its `http://localhost` address under **Bring your own local app**. The [user guide](docs/GUIDE.md#record-your-own-application) explains what is supported.

### Chrome extension

```bash
npm run ext:build
```

Open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, and choose `apps/extension/dist`. Run `npm run ext:demo` for a practice site at `http://127.0.0.1:4180`.

## Agent handoff

Every report with a generated test can be copied or downloaded as a Markdown packet. It contains the steps, evidence, exact test, reproduction status, and instructions for a coding agent.

BugReel can also start a [Devin](https://devin.ai) session directly. Direct submission requires a confirmed reproduction, review of the exact packet, explicit consent, and a visible spending limit. See [setup](docs/GUIDE.md#connect-devin).

## Project structure

```text
bugreel/
├── apps/extension/     Chrome extension: service worker, capture script, side panel
├── packages/core/      Shared model, normalization, redaction, schema, generators
├── src/
│   ├── app/            Pages and API routes
│   ├── components/     Dashboard, evidence, and test views
│   └── lib/            Recording, generation, replay, and result classification
├── tests/              Application test suites
└── docs/               User guide, architecture, and extension documents
```

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run typecheck` | Check types in the app and extension |
| `npm test` | Run the application suite |
| `npm run test:extension` | Build the extension and run its suite |
| `npm run ext:package` | Create the extension ZIP |

## Documentation

- [User guide](docs/GUIDE.md): results, supported actions, configuration, and troubleshooting
- [Extension documentation](apps/extension/README.md): capture details, permissions, and export formats
- [Privacy](docs/extension/PRIVACY.md): what the extension stores and what it never reads

## License

[MIT](LICENSE) © 2026 Rehan Khaliq
