# RepoLab workflows

Run `npm run build` and `npm start`, then open the local Studio URL. In a source checkout, replace `repolab` below with `node packages/repolab/dist/cli.js`. The interactive viewer can show the checkout example without running a browser on the server. Opening a snapshot never evaluates its code.

## Understand

The architecture diagram, dependency graph, chat and Trace share the source panel. List, Context, Docs, Explainer video and Tools remain available in the second row.

In **Trace**, search for visible text or upload a cropped PNG, JPEG or WebP. The first screenshot loads the English Tesseract worker, WebAssembly core and language data from the RepoLab server. The image stays in the browser. Select a recognized line, edit its text, then select a possible match. Follow an import to open its source evidence. Trace normalizes spacing and punctuation, so confirm matches in the source panel. Its routes follow the analyzer's recorded non-type imports, up to 300 files and ten hops. Runtime behavior, HTTP boundaries, translated labels and dynamically generated UI can be absent. Select a related history entry to open Rewind.

## Experiment

Keep using Change Lab for refactoring scenarios, Work Radar to plan parallel work and Blackout to simulate a file failure.

### Layers

From your Git repository, export first-parent changes to an untracked location. To capture successive work before a commit, use the same HEAD and limit, and supply the previous export.

```sh
repolab history . --limit 6 --out history.json
repolab history . --worktree --label "Layout" --out layout.json
repolab history . --worktree --previous layout.json --label "Copy" --out both.json
```

Import the last file in Layers. Alternatively save another revision of the same project in Studio and choose **Find saved revisions**. Check that the source and revision match. Comparisons of saved snapshots do not verify ancestry. Downloads include full before and after text for changed files. Keep them private. Each recorded task covers changes between checkpoints, including eligible untracked files. Concurrent edits between checkpoints cannot be attributed to individual agents. You can also create a layer in the source editor.

Uncheck tasks to preview selective undo. RepoLab preserves the identity of unchanged lines across recorded edits. If a surviving edit needs removed lines or an unavailable insertion point, resolve the conflict before exporting. Independent text edits can still interact in the running app. Review the undo patch against the **full** stack in a disposable checkout, then use `git apply --check restore.patch` before applying it yourself. No repository writes happen on import, preview or download. The patch covers text only, excludes modes and binary data, and represents renames as removal and addition.

The CLI covers accepted JavaScript, TypeScript and Python source. Imports have a 40-layer, 800-change, 12 MB limit and a 500,000-character per-file limit. Use a smaller commit window if necessary.

### Handoff

To run the entire browser check from this checkout, build first and use `npm run test:replay`. The script starts three temporary HTTP servers on loopback, tests the deployment, reduces a failure, then verifies a repaired target. It prints the output directory under `.tmp/` so you can inspect the three JSON reports in Studio. This test requires a local Chrome or Chromium installation.

Use **Checkout example** to experiment with switching release formats while an order is in progress. Both versions should pass separately. Try a switch before payment, then send the failing transition to Rescue. The checkout simulation runs deterministic built-in behavior. It does not test the currently open repository.

For actual apps, start two **trusted, disposable** local test builds with matching paths. The CLI uses an installed Chrome or Chromium, with `--browser` or `REPOLAB_CHROMIUM` available for custom paths. It allows HTTP loopback test URLs, blocks service workers and WebSockets, and maps requests at the starting origin to the chosen release. The open document keeps its JavaScript and browser state through the switch. Only future HTTP requests change destination. Each trial starts a clean context. Test servers must reset their own persistent state, and should have external side effects disabled. This runner is for trusted local tests and provides no OS isolation.

```sh
repolab capture --before http://127.0.0.1:3000 --out journey.json
repolab handoff journey.json --before http://127.0.0.1:3000 --after http://127.0.0.1:3001 --out handoff.json
```

Capture records clicks and selectors. Alt-click an element for an expected text assertion and press Enter in the terminal to finish. Fill in placeholders with synthetic values. You may also use **My application** to author a journey. Only share reviewed files. Selectors, fixture values and assertions can contain private data. A journey may include up to 40 steps, using CSS selectors, exact trimmed text (`expect`), field content (`value`), `click`, `fill`, `reload` and `deploy`. For example:

```json
{
  "name": "Submit an order",
  "steps": [
    {"action":"fill","selector":"#total","value":"12"},
    {"action":"click","selector":"#pay"},
    {"action":"expect","selector":"#receipt","value":"Paid 1200 cents"}
  ]
}
```

Handoff runs two baselines, then inserts a switch between each pair of actions (up to 39 non-deploy steps). Use `--cut 2` for a single switch after step two or `--rollback` for the reverse direction. Import the report in Handoff to inspect each outcome. Failed baselines make transition attribution inconclusive.

## Debug and learn

### Rescue and Proof of Fix

```sh
repolab rescue journey.json --before http://127.0.0.1:3000 --out rescue.json
repolab proof rescue.json --before http://127.0.0.1:3000 --after http://127.0.0.1:3001 --out proof.json
```

Select the matching tool in Studio to load its report. Rescue requires repeated failure on the same action and release before attempting up to 64 reductions. It keeps the failing action, remaining assertions and a passing no-deploy control when one exists. This is a bounded reduction and cannot guarantee a global minimum or identical root cause. The files include replay instructions, not the test server or database.

For a failing forward transition, transfer it from Handoff to Rescue and download the journey. Use both `--before` and `--after` when reducing. For Proof add `--fixed http://127.0.0.1:3002` to provide the repaired target. Proof repeats the original and the candidate twice each. A verified result covers these assertions only. Imported reports are labeled separately and do not execute in Studio. Exit code 2 indicates failed Handoff checks, an unreproduced Rescue case or an unverified fix. Operational errors return 1.

### Rewind

Load a history file, choose a commit, and locate the changed file from the earlier source. Try a repair, compare it with the recorded edit, and reveal the unified diff. The exercise checks text, so other correct implementations may differ. The source pane remains on the open snapshot. Checkout history is illustrative. Export your own Git history for real commits.

## Local verification

The Windows build passed the viewer and CLI builds and 27 Rust tests. Of 38 Node tests, 37 passed in the full run. The clean-install check exceeded its timeout in the sandbox and passed separately with the offline npm cache outside it. The browser checks covered local English OCR, Git history import, selective undo and conflicts, Rewind, and importing all three replay reports. The three-build fixture passed both baselines, failed at two of three deployment boundaries, and reproduced the same failure after reducing five steps to four. The repaired target passed twice.
