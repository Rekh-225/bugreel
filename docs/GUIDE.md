# BugReel user guide

This guide covers the local application. For the Chrome extension, see the [extension documentation](../apps/extension/README.md).

- [Results](#results)
- [Record your own application](#record-your-own-application)
- [What is recorded](#what-is-recorded)
- [Where data is stored](#where-data-is-stored)
- [Agent packets](#agent-packets)
- [Connect Devin](#connect-devin)
- [Demo Store](#demo-store)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)

## Results

| Result | Meaning | What to do next |
| --- | --- | --- |
| **REPRODUCTION CONFIRMED** | The test passed and observed the recorded HTTP status and error code from the same request. For the Demo Store it also requires the visible error. | Hand the report and test to whoever will fix it. |
| **NOT REPRODUCED** | The scenario completed with no known missed steps, but the failure did not appear. | Check whether the bug depends on data or state that existed before recording. |
| **INCOMPLETE RECORDING** | The failure did not appear, and some actions could not be replayed. The report lists them. | Record again without those actions if possible. |
| **REPLAY ERROR** | A browser, selector, timeout, or process problem prevented a conclusion. | Open **Execution details** in the report. |

A passing reproduction test means the bug was observed. It does not mean the application is fixed. A fix also needs a test of the correct behavior.

## Record your own application

Enter an `http://localhost:<port>` or `http://127.0.0.1:<port>` address under **Bring your own local app**. The app must be running before you record and before you replay.

- The first HTTP 5xx response during the recording becomes the failure that the test checks for.
- Recording covers one tab and one origin. Requests to other origins are blocked while recording.
- Each control needs a stable way to find it again: a `data-testid`, `id`, label, placeholder, name, or unique button text.

## What is recorded

| Replayed | Reported as missed |
| --- | --- |
| Buttons and links | Passwords and private fields |
| Text fields | Date, slider, and color fields |
| Single-choice dropdowns | Multiple-choice lists |
| Checkboxes and radio buttons | Rich-text editors and file uploads |
| Form submission and navigation | Embedded frames, other tabs, drag and drop |
| | Clicks on elements that are not controls |

Missed actions are listed by the name of the control, never by what was typed. Because passwords are never recorded, flows that require signing in cannot be fully replayed.

Hovering and scrolling are not detected. Neither are keyboard shortcuts that a page handles without cancelling the key press.

The local application saves the text typed into ordinary fields, because the test needs it. Review a report before sharing it.

## Where data is stored

Sessions stay on your machine in `.bugreel/`, which Git ignores:

```text
.bugreel/sessions/<session-id>/
├── session.json
├── reproduction.spec.ts
├── recorded-failure.png
├── replay-<run-id>.png
└── runs/<run-id>/
```

Completed reports remain available after a restart. One recording or replay runs at a time.

BugReel is designed to run locally. Do not expose the server to a network: its routes control a browser and can start a paid agent session.

## Agent packets

**Copy Agent Packet** and **Download packet** are available for every report with a generated test. The packet contains the report, steps, missed actions, console and network evidence, exact test, repository context, and instructions to work on a separate branch.

It also states the reproduction status, including when the test has not been run yet. Screenshots, uncommitted changes, and credentials are not included.

## Connect Devin

Set these values in the server environment or in an untracked `.env.local` file, then restart BugReel:

```dotenv
DEVIN_API_KEY=
DEVIN_ORG_ID=
DEVIN_MAX_ACU_LIMIT=10
```

The key needs permission to create sessions. The limit is optional, defaults to 10, and accepts whole numbers from 1 to 100. Never commit these values or use `NEXT_PUBLIC_` variables for them.

Submission requires a confirmed reproduction, review of the exact packet, explicit consent, and the displayed limit. BugReel never resends a request that is pending, sent, or uncertain. If a request times out, check Devin before trying again.

## Demo Store

The bundled store has one product and one deliberate bug. No real orders or payments are involved.

| Checkout state | Result |
| --- | --- |
| No discount applied | HTTP 200 and a success message |
| `SAVE20` typed but not applied | HTTP 200 and a success message |
| `SAVE20` applied | HTTP 500 with `DISCOUNT_CHECKOUT_FAILURE` and a visible error |

## Testing

Stop any running BugReel server first. The application suite starts its own server with a test-only browser connection.

```bash
npm run typecheck
npm test
npm run test:extension
```

Agent tests use simulated responses and never create a real session. Visual comparisons run on Windows, where the reference images were made. See [AGENTS.md](../AGENTS.md) for more commands and settings.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| A request to control the browser is rejected | Open `http://127.0.0.1:3000`. Other hosts and ports are refused, including `localhost`. |
| Chromium does not start | Run `npx playwright install chromium`. On Linux, add `--with-deps`. |
| Port 3000 is in use | Stop the other process, or use the BugReel server that is already running. |
| A report has no generated test | A local app recording needs an HTTP 5xx response. A Demo Store recording needs a checkout. |
| The result is INCOMPLETE RECORDING | Read the list of missed actions in the report. Recordings from earlier versions should be recorded again. |
| Tests cannot connect to port 9333 | Stop the normal server and let `npm test` start its own. |
| The replay browser cannot be shown | Set `BUGREEL_REPLAY_HEADLESS=1` on the server. Recording still needs a visible browser. |
| The outcome of a Devin request is unknown | Check Devin for an existing session before sending again. |
