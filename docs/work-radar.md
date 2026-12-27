**Parallel Work Radar** is RepoLab's workspace for coordinating several planned changes against one pinned repository snapshot. It uses the existing Rust dependency analyzer and requires no model key.

Choose **Try Work Radar** on the homepage to open the checkout demo. Choose **Try three tasks**, then **Scan planned work**. Two tasks edit separate caller files. A third changes their shared orders module. The two caller tasks share a suggested batch while the shared-module task needs coordination with both.

For your own repository, create tasks with a name, objective and declared edit files. The tasks can represent developers, features or work you intend to hand to coding assistants. The board describes intended scope. RepoLab does not observe active editor sessions, track other agents or execute the tasks.

The interaction matrix distinguishes six outcomes.

| Relationship | Evidence |
| --- | --- |
| Shared edit | Both tasks list at least one identical file in their declared scope. |
| Dependency handoff | An edit file in one task reaches an edit file in another through the analyzed import graph. |
| Shared entry point | A candidate entry point reaches both edit scopes through source-backed paths. |
| Shared consumer | Another analyzed module reaches both edit scopes. |
| None found | The complete analyzed graph has no modeled interaction between the declared scopes. |
| Unknown | No interaction was found, but incomplete analysis prevents an independence conclusion. |

When several relationships apply, the matrix shows the first applicable category in the table. Selecting a cell reveals the reason and supporting paths. Every existing import step links to the source range used by the analyzer. The same unchanged external or internal dependency used by two unrelated callers does not alone establish a coordination warning.

Suggested batches use deterministic greedy graph coloring. Pairs with a modeled coordination need are put in different batches. Unknown pairs are also separated. Tasks in a batch have no modeled pair interaction. These suggestions do not establish safe parallel execution or prescribe implementation, integration or merge order. Static imports cannot establish whether two changes will produce a Git conflict or runtime regression.

Choose a task under **Task handoff** to preview or download its Markdown brief. The brief contains the objective, declared edit scope, coordination partners, relevant paths, entry point candidates and a bounded source context pack. The context manifest records included and omitted files. These exports include source excerpts, so their contents follow the privacy of the analyzed repository. No model or agent is called when a brief is generated.

**Save board** downloads a task board with the revision, source content identity, analyzer version and configuration fingerprint. Import validates that identity before recomputing the result. Stale task boards are rejected. Boards stay in the browser until exported and are not retained by the service.

The CLI and TypeScript API use the same Rust evaluator.

```sh
repolab radar . --tasks tasks.json
repolab radar . --tasks tasks.json --include-type-only --json
repolab radar . --document repolab-task-board.json --out coordination.md
```

A tasks file is an array.

```json
[
  {
    "id": "checkout",
    "name": "Checkout changes",
    "objective": "Update the checkout behavior and coordinate the orders contract.",
    "files": ["src/web/checkout.ts"]
  },
  {
    "id": "orders",
    "name": "Order implementation",
    "objective": "Refactor order processing while preserving caller behavior.",
    "files": ["src/orders/service.ts"]
  }
]
```

Library users call `evaluateWorkRadar(report, request)`, `radarBoard(result)`, `importRadarBoard(report, board)` or `renderCoordinationBrief(result)`. The authenticated HTTP equivalent is `POST /api/snapshots/:id/work-radar`, accepting `{ tasks, includeTypeOnly }` or `{ board }`. Private views require their original session authorization.

The feature supports up to 2,000 analyzed files, 20,000 dependencies, 12 tasks and 12 edit files per task. Type-only connections are excluded by default. Each displayed witness includes at most 64 files. Entry point evidence shows at most 50 witnesses per task. The task context pack uses an estimated budget of 3,000 tokens. Full consumer-file IDs remain in the JSON output even when path displays are bounded.

Framework routes and graph roots are entry point candidates. Roots can be tests or utilities. Excluded source, external calls, runtime data flow, unrecorded work and edits outside the declared task scopes remain outside the model.

Validation includes disjoint-file behavior overlap, shared edits, dependency handoffs, untouched shared dependencies, conservative handling of incomplete analysis, type-only scope changes, batch separation, deterministic results, private access, stale board rejection, source-linked handoff exports and CLI agreement. Local browser checks cover the matrix, source navigation, task downloads, board import, retained navigation state, mobile width and existing tool navigation.
