**RepoLab Change Lab** helps compare refactoring alternatives before changing source code. It adds planning to the existing architecture, dependency, chat, and documentation workflows. The same Rust analyzer supplies the web API, TypeScript library and CLI results.

Open a repository in Studio and choose **Change Lab**. The homepage **Try Change Lab** button opens the checkout demo directly in the new tool. Choose **Try two example plans**, then **Compare plans**. One alternative removes the orders-to-storage dependency. The other adds a reverse dependency and introduces a cycle.

A plan can remove existing dependency connections and propose new connections between analyzed files. Choose a focus file to see which other files depend on it. Choose an optional boundary file to ask whether any analyzed dependency path still leads from the focus to that boundary.

The comparison shows dependent files, entry point candidates, cycle groups and boundary reachability. Open an alternative below the table to inspect source-linked witnesses and added or removed dependents. Existing steps open the underlying import range in the source viewer. Proposed steps have no source location and are labeled accordingly.

The useful outcomes are concrete.

- Compare an extraction idea with an adapter or redirection idea against the same source revision.
- Find a remaining transitive path after removing a direct dependency.
- Detect a new strongly connected component introduced by a proposed connection.
- See that reducing dependent files may also disconnect a candidate entry point that needs further review.
- Carry the rationale, assumptions, source paths and comparison into a refactoring PR using **Decision brief**.

**Save plan** downloads a JSON document containing the request and the snapshot identity. Import validates the revision, content identity, configuration fingerprint and analyzer version before recomputing the result. A stale document is rejected. **Evidence JSON** includes the full affected-file IDs and bounded supporting paths. Exported plans and briefs contain file paths and may contain source excerpts. Choose their recipients accordingly. Plans stay in browser memory until exported. The server does not retain them.

The CLI uses the same evaluator.

```sh
repolab plan . --focus src/orders/service.ts --boundary src/data/store.ts
repolab plan . --focus src/orders/service.ts --scenarios alternatives.json --json
repolab plan . --document repolab-change-plan.json --out decision.md
```

The scenarios file is an array.

```json
[
  {
    "name": "Redirect through an adapter",
    "rationale": "Move the dependency to an existing adapter and inspect the structural effect.",
    "removeEdgeIds": ["<edge ID from the snapshot>"],
    "addEdges": [
      { "from": "src/orders/service.ts", "to": "src/data/adapter.ts" }
    ]
  }
]
```

Every proposed file must already exist in the analyzed snapshot. A plan cannot create files or model implementation details inside a function. Use the existing source patch overlay and revision review workflows to validate actual source edits.

The HTTP endpoint is `POST /api/snapshots/:id/change-lab`. It accepts a request with `focusFile`, optional `boundaryFile`, optional `includeTypeOnly`, and `plans`. Import uses `{ "document": <saved document> }`. Private snapshots require the same session authorization as their source views. Library users can call `evaluateChangeLab(report, request)`, `planDocument(result)`, `importChangePlan(report, document)` and `renderChangeBrief(result)`.

The model has explicit limits.

- Up to 2,000 analyzed files, 20,000 dependencies, four alternatives and 24 edits per alternative.
- Type-only dependencies are excluded by default. Enabling them affects the entire comparison.
- A removal represents every analyzed import in that file-to-file connection. An addition represents a hypothetical runtime import.
- Entry point candidates are fixed from the original graph. Adding a cycle cannot hide an existing candidate by changing its incoming degree. Roots may also be tests or utilities.
- Each result displays up to 100 dependent witnesses, 50 entry point witnesses, and 64 files per path. Counts and affected-file IDs cover the bounded graph even when witness displays are truncated.
- No path is a statement about the analyzed graph. Incomplete parsing or unresolved references make an absent isolation path inconclusive. Excluded files and external dependencies remain outside the model.
- Cycle comparisons report new, removed or changed groups by their member sets.
- Results establish structural reachability. They do not establish runtime execution, preserved functionality, failure probability or test coverage.

Validation covers directed paths, cycle introduction and removal, type-only imports, deterministic input ordering, incomplete graphs, malformed requests, private access, stale plan imports, CLI agreement and unchanged source. A local Chrome check also covers editing alternatives, source navigation, plan downloads and imports, navigation state, light theme and mobile overflow.
