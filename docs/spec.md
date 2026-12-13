# RepoLab production build prompt — full feature parity

RepoLab is an open-source, deterministic repository explorer for code review. Open a repository, understand its architecture, compare two Git revisions, and follow a changed dependency to the exact source and any architecture rule it violates.

Build the documented user-facing features of GitDiagram and GitVizz, including their media, chat, agent and programmatic workflows, then ship RepoLab's evidence-based PR review, source patch previews, and rules with executable examples. Add Upgrade Check so a library release can link each downstream team to the lines in its own application affected by that upgrade. Full parity is required for v1.0. The launch demo starts with a real change, highlights the affected part of the architecture, and explains the finding beside the edge. The deterministic analyzer and rule evaluator run without an account, model key, or Docker. Local analysis works offline once the CLI is installed and the Git objects are present.

Keep this document as `docs/spec.md`. Start with the v0.1 prompt below. Use the parity matrix and the release gates to track the complete v1.0 scope. Work one milestone at a time. The package name and hosted demo URL are provisional until verified.

## Copy into CLAUDE.md

```markdown
# RepoLab

Read docs/spec.md and implement only the requested release. For a new build, start with v0.1.

Write the production analysis engine in Rust from v0.1. Use TypeScript for the Node.js CLI, compiler integration, and React web explorer. Route every architecture finding through the Rust engine. Keep the analyzed source inert. Use immutable Git snapshots for comparisons, and retain source evidence for every finding. Show unsupported and incomplete analysis explicitly.

Keep one analyzer and evaluator behind the CLI, reports, and web views. Generate the worked examples from real fixture commits with that evaluator. Verify the release gate and record the actual checks and blockers before advancing.
```

## Full parity requirements

Use the upstream product documentation as the behavioral reference. Before implementation, record the reviewed upstream commits and inventory their documented, working user-facing features, including public web routes, tool integrations, library methods, inputs, outputs, and configuration prerequisites. Record preview features separately and still implement the previews listed below. Add release tests for any documented feature found during the inventory that is absent from this matrix. Label unverified upstream claims and roadmap items as such. Maintain one checklist in `docs/reference-parity.md`, with an upstream link, local implementation, runnable fixture, and verification evidence for each claim.

Match the user-visible capability and its practical entry point. Use RepoLab branding, code, diagrams, and API names. For the URL shortcut use a direct equivalent such as `https://<repolab-host>/<owner>/<repo>` and retain explicit ref selection. Establish a documented compatibility matrix for language, provider, and integration versions. Verify conditions against the pinned reference when behavior is ambiguous. Follow the license for any code or asset reused, at its actual path and revision. GitDiagram identifies its repository as MIT. GitVizz identifies its web apps as AGPLv3 and its core library as Apache 2.0. Prefer independently written code and keep third-party notices for approved reuse.

### GitDiagram requirements

| ID | Behavior to reproduce | Acceptance evidence |
| --- | --- | --- |
| GD1 | Open a public GitHub repository by pasting a URL or using a short direct link. | An anonymous user can open a supported public repository, choose a branch/tag/commit, and share an immutable view. Repository names and commit IDs go into validated paths. |
| GD2 | Connect a private GitHub repository with a user-supplied read token. | An authorized user can analyze a private fixture. An unauthorized browser session receives neither data nor private artifact metadata. Verify auth errors and credential removal. |
| GD3 | Generate an AI architecture diagram and stream its explanation. | A real configured model yields clickable architecture components and connections with validated source links and a streamed explanation. Retry, cancellation, and unsupported evidence produce explicit states. Also retain the independent no-key map. |
| GD4 | Click components to open underlying files or directories and export the map as PNG or Mermaid. | Navigate both directions between diagram and source. Export the full view and the selected revision diff independently. Verify that Mermaid parses and PNG is readable. |
| GD5 | Read architecture as Markdown and through a remote, read-only MCP service. | Open a Markdown URL for an explicitly published map. An unauthenticated MCP client can search published maps and retrieve an architecture explanation, components, connections, Mermaid, and available video metadata. Provide local read-only MCP and verified setup examples for Claude Code, Codex, Gemini CLI, and Cursor. |
| GD6 | Generate and watch short narrated repository videos. | A configured renderer writes approximately one-minute, captioned landscape and vertical MP4s from the selected snapshot. A gallery supports browsing, playback, and downloads. Verify a real render and public playback separately. |

### GitVizz application and library requirements

| ID | Behavior to reproduce | Acceptance evidence |
| --- | --- | --- |
| GV1 | Analyze GitHub repos, local directories, and ZIP archives. | Equivalent accepted source yields equivalent graphs across intake paths. Preserve a verified commit where available and a content identity for archives with unknown provenance. Read notebook code cells through bounded extraction. |
| GV2 | Explore file structure and source. | Browse and search the accepted tree, jump to matching line ranges in a syntax-highlighted viewer, and keep the selection when moving between source and graph. |
| GV3 | Explore an interactive dependency graph. | Search exact and fuzzy names, filter node/relationship types, inspect inbound/outbound links and neighborhoods, and find source-backed paths. Provide an accessible list as well as visual navigation. |
| GV4 | Analyze the core library's documented language/framework inputs. | Ship and test JavaScript, TypeScript, JSX, TSX, Python, and notebook inputs. Cover documented React and Next.js patterns, including testable route conventions, plus Express for RepoLab. Record any documented framework recognition cases separately from semantic support. Mark unsupported or ambiguous facts in the coverage report. |
| GV5 | Chat with the repository using retrieved code and graph context. | Verify real multi-turn answers over a pinned snapshot with exact source citations. Support configured OpenAI, Anthropic, Gemini, and Groq providers. Verify each advertised adapter with a real smoke test. Add documented local-provider integration where supported by the pinned baseline. |
| GV6 | Build an LLM-ready context pack, with or without calling a model. | Select files, symbols, folders, or a graph neighborhood. Preview exclusions, excerpts, relationships, estimated budget, and truncation. Copy or download deterministic Markdown and a structured manifest. |
| GV7 | Generate repository documentation. | Produce architecture, entry-point, module, and onboarding docs with source links. Verify repo-wide and module scopes, deterministic output, and configured model explanations. Show stale output when the source snapshot changes. |
| GV8 | Provide a standalone programmatic analysis path and portable output. | A TypeScript API and thin Python SDK expose the same analyzer and graph model. Verify notebook consumption and interactive HTML export plus JSON, GraphML and CSV exports against actual graph objects. Support returning a NetworkX graph via the Python SDK's optional adapter. |
| GV9 | Provide the documented graph analysis toolkit. | Inventory and test every documented query category and method against fixtures. Include the categories below. Match results by behavior, coverage and return shape appropriate to each SDK. |
| GV10 | Support private remote repo workflows and self-hosting. | Verify scoped token intake, separately configured GitHub login/App integration where the pinned app supports it, and a documented self-hosted setup. Add equivalent provider diagnostics and optional trace observability for maintainers, with source capture disabled by default. |

GV9 includes fuzzy search, node and edge filters, in/out neighbors, paths, connected components, bounded supported static data-flow queries, dependency layers, anti-pattern candidates, circular dependencies, possibly unused code, interface mismatches, similar structures, security-sensitive code markers, possible test gaps, external dependency summaries, entry points, subgraph composition, AI context building, and statistics. Add individually traceable checks to the matrix. Distinguish coverage-file evidence from heuristics, and label attempted static matches as incomplete when the analyzer cannot justify a result. Offer defensive review insights as location and rationale for inspection.

### Implementation milestones for parity

The v0.1 through v0.4 prompts below are independent releases and preserve their release gates. The following additional milestones complete the feature set. Keep each milestone runnable end to end.

| Milestone | Build | Gate |
| --- | --- | --- |
| v0.5 | Public and private GitHub intake, direct links, ZIP input, broader parser adapters, and diagrams from remote snapshots. | Verify GD1, GD2, GD4, GV1, GV2, GV3 and GV4. Test equivalent intake, input bounds, visibility, and a public link on a configured test deployment. |
| v0.6 | Configured AI diagrams, streamed explanations, repository chat, context and docs. | Verify GD3 and GV5–GV7 with real configured providers. Test missing keys, failed providers, cancellation, citation rejection, and deterministic no-key workflows. |
| v0.7 | SDKs, notebook use, graph toolkit, exports, and advanced private connections. | Verify GV8–GV10 with supported environments, a clean-install exercise, and source-backed fixtures for every analyzer operation. |
| v0.8 | Markdown routes, scoped MCP, published explainer gallery, and short narrated render jobs. | Verify GD5 and GD6 with an actual MCP client, both MP4 aspect ratios, captions, and private export boundaries. |
| v0.9 | Build entry-point review with revision-matched CI evidence, source patch previews, tested architecture decisions, and portable reports. Complete the timeline and coding-agent maps. | Verify the two-entry-point PR walkthrough, stale evidence rejection, preview-to-actual graph equivalence, trusted-base policy, and report reproduction. |
| v0.10 | Ship Upgrade Check for typed npm packages consumed by TypeScript apps. A release-note link opens a worked example and lets a reader check their own project. | Reproduce one real package migration, verify affected, unaffected and unresolved consumers, and open the shared link from a clean browser. |
| v1.0 | Consolidate all previous capabilities and the additions below into a verified open-source release. | Every GD/GV item, every requested RepoLab addition, and the clean-install and performance gates have recorded results. Mark blocked prerequisites transparently and finish them before claiming full parity. |

### Stack and data model for full parity

Use the first-party Rust engine, TypeScript/Node.js CLI, React/Vite viewer, and Git-based snapshot model from v0.1. Build framework and language adapters around one versioned graph schema. Use Oxc inside Rust to extract JS/TS syntax and source evidence. Use the TypeScript compiler API in Node for project-aware module resolution. Add a bounded Tree-sitter adapter for Python. Share evidence and analysis rules across CLI, web, exports, and GitHub Actions. Keep the Python SDK as a wrapper over the same versioned engine or report interface. Pin compatible tools based on current official docs and test installations before documenting them.

For hosted intake, streaming, share links, MCP, and media jobs, use a TypeScript/Fastify service with bounded queues, deadlines, and scoped artifact access. A single instance may use SQLite and local file storage. Add shared artifact storage or a separate worker when the deployment actually needs it. For media, use an isolated render worker with pinned FFmpeg tooling, a configured TTS provider, and source-linked scenes. Accept supplied URLs only through validated repository/provider entry points. Analyze repository content as data in every intake path. Give hosted workers least privilege and a documented authorization model. Configure model endpoints through trusted settings. Inspect and approve the scope of code before sending it to a provider. Treat providers and source text as untrusted and validate their output, citations, and scope.

Use one snapshot identity containing repository identity, immutable commit or content hash, analyzer version, config, and coverage. Tag facts as parsed, declared, suggested, hypothetical, or observed. Distinguish imported CI observations from observations collected by the later local runtime plugin. Put the producing source references on the facts. Bind a report, generated doc, video, or comparison to its exact inputs and permissions. Public sharing applies only to artifacts explicitly marked public. Apply the same visibility boundary in HTML, Markdown, downloads, MCP, provider traces, and caches.

## RepoLab additions beyond parity

### Review a PR by feature and see what its tests exercised

Make this the main RepoLab demonstration. The review brings together three questions on one screen. Which user-facing entry points could this PR affect? Which of those paths did the tests actually exercise on this revision? Which exact source change should the reviewer inspect?

Build a change review from pinned base and head snapshots, with added or removed dependencies and modified code where the dependency edges stayed the same. Trace each material change to affected routes, commands, or exports through the supported graph. For every displayed path, show its direction and relation types, the changed import or source range, and the snapshot it came from. Group by entry point, then show declared owners and applicable rules. Never equate a short graph path with a measured probability of failure. Imports alone establish structural reachability. Mark missing adapters, unresolved imports, and truncated paths explicitly.

Import test evidence from the project's **existing CI**. Start with one verified Node test adapter feeding a small versioned format with head commit and source hashes, producer and run ID, collection scope, test identity, pass/fail status, observed source ranges, and optional direct call evidence where the producer supports it. Per-test attribution requires data collected per test. Aggregate coverage may show a range that ran, while test identity remains unknown. Link the run and the source. Accept stale results as history and exclude them from current findings. Display distinct states for an observed changed range, an observed path, a range absent from an adequately scoped run, and unavailable or incomplete evidence. A passing test proves its recorded assertions. A covered line establishes an observation at that line.

Use this evidence to suggest which existing tests to run next. Rank only candidates with explainable links through matching historical observations, explicit entry-point mappings, or supported source references. Show why each was suggested and highlight impacted paths with no usable evidence. Give the reviewer a copyable command from documented test configuration when available. Test selection is advisory. RepoLab never narrows a repository's normal CI suite automatically. The first milestone uses read-only artifact intake from tests already run by the repository. The Go supervisor remains a later plugin.

**Acceptance:** Design a public fixture PR where a changed checkout module is reachable from web checkout and a bulk-order API. Its existing tests record the changed range during web checkout. The bulk-order route has missing or explicitly incomplete evidence. The report shows both possible paths, distinguishes the test evidence, and links to the exact change, relevant test run, and rule result. When a real bulk-order test runs for the same head and covers the change, the corresponding evidence state updates. Evidence from a previous commit or a different file hash cannot clear the gap. Also test a PR with a behavior-only change where the set of imports stays identical.

### Preview an actual source fix and recompute the review

Retain the quick graph-only what-if view for exploring a dependency idea. Add a second mode that accepts an inline edit or a user-provided unified diff and applies it to an ephemeral source overlay against the exact head snapshot. Analyze the overlay with the same engine as the normal review. Compare before and after findings and paths, surface regressions introduced by the fix, and show unresolved imports and unsupported edits. Offer a patch download. Keep the checkout, Git index, policy state, and actual CI results separate from the overlay. Parsing an edit does not run the target repository or its tests. Test evidence for previously analyzed code becomes stale where the patch changes the input it covers.

Show three explicit origins in the viewer: existing head, hypothetical graph edit, and parsed source patch. Attach snapshot and overlay hashes, touched files, and comparison settings. Reject a patch that fails its context or points outside the scope, exceeds bounds, or tries to alter approved policy. Do not stitch blind patch hunks onto the working tree. Measure correctness by comparing an overlay result with a fresh analysis of the same applied source. Keep test verification explicit after users apply a fix.

**Acceptance:** A proposed patch removes a forbidden import but introduces a new dependency cycle via an alias. The UI shows both outcomes with source references and keeps the real report intact. A corrected patch removes the finding and the new cycle from the preview. After an independent application and rerun, the actual graph matches the validated overlay result for supported files. Test mismatched patch context, changed alias configuration, and missing evidence.

### Make each architecture rule answerable with examples

Add a versioned, declarative architecture decision record that links the explanation and owner to an approved rule ID, covered paths, and testable **allowed and forbidden examples**. Use small fixture pairs or explicitly pinned comparisons. Add a rule test command that runs the same evaluator and catches rules that are too broad, too narrow, or evaluated with inadequate evidence. Rules under review may display a simulated result. Use the trusted base policy for actual PR enforcement. Show proposed policy changes to the reviewer, including examples with a changed result.

Rule suggestions must answer why a maintainer might care and supply the source or graph evidence and its limits. Keep them reviewable. A confirmed violation shows the exact source, rule and ownership. Allow a maintainer to record a scoped exception with a reason and, where applicable, an expiry. Retain approved exceptions in the history and preserve gaps as explicit states.

**Acceptance:** A maintainer creates a rule forbidding UI code from importing the database layer directly. Verify that UI-to-service and service-to-DB examples pass, while a direct UI-to-DB example fails with the exact import. A PR weakening the rule shows changed example outcomes and still runs under the approved base policy. Label unchecked fixtures accurately.

### Publish the review as a reproducible evidence bundle

Keep the before/after source and architecture panes, inline explanations, baseline disposition, CODEOWNERS, and shortest supporting paths. Generate offline HTML, machine-readable JSON, and selected-view Mermaid/PNG, with exact revisions, analyzer version, config fingerprint, evidence and coverage. Include a verified command to recreate the static analysis and instructions for re-importing the compatible test evidence. A source-minimized export shows linkable sources and run IDs without bundling private code or full logs by default. Explain which evidence depends on the recipient's repo or CI access. Mark policy outcomes, source patch previews, and observed test evidence by origin. Use a manifest of artifact hashes for integrity checks. A hash verifies artifact identity and the importer must track whether it can verify provenance.

**Acceptance:** An independent reviewer opens the fixture report offline, reproduces the static finding with the documented command, and imports the matching sanitized test artifact to reproduce the displayed review. Test both the forbidden import and dependency cycle examples and check public exports for source and credential leaks.

### Timeline and maps for coding agents

Keep the timeline of pinned revisions. Show when an edge, cycle, or rule failure first appears **within the analyzed set**, link the transition to source, and mark skipped or inconclusive revisions. Keep layouts stable enough for comparisons.

Generate scoped agent context from the same review: entry-point witnesses, confirmed violations, approved exceptions, usable test evidence and open gaps. Support the existing source-linked context export and an optional generated block in `AGENTS.md` or `CLAUDE.md` with a drift check. Preserve human-written content. Keep hypothetical findings out of default agent evidence.

### Build and verify the flagship in this order

- Start with static paths and source evidence from the existing v0.4 graph. Add one CI producer adapter and verify mapping against the two-entry-point fixture.
- Add source overlays and prove a preview can catch a second violation.
- Add rule examples and trusted-base enforcement checks, then export the review bundle. Complete the timeline and agent map as separate slices within v0.9.
- Publish a worked demo showing the change, affected paths, missing test evidence, and a patch that exposes a second issue before a real rerun verifies the result. Ask a developer unfamiliar with the fixture to identify an affected feature, explain an evidence gap, and locate the exact import without guidance. Record outcomes and improve the workflow before claiming that it is easier to review.

### Upgrade Check — “Will this release break my app?”

A package maintainer puts **Check this upgrade against your app** in the release notes. Opening it shows the exact package, old version, new version, and a worked example anyone can explore without signing in. The reader can enter a public TypeScript repository and choose a commit, or copy a command to analyze a private checkout on their own machine. This extends the existing review across a package boundary. A single publisher link serves many consumers, each with different imports, affected features, and owners.

**First interaction.** Show the most actionable new diagnostic first. Connect the old and new package declarations to the application's exact usage and, where the graph supports it, to the route, command, or public export that depends on it. Clicking any step opens its source at the analyzed revision. Identify any prior error at that site. Offer a copyable summary for the dependency update PR. Use the existing overlay to let a reader edit a usage and rerun the two checks. Label a successful edit with the diagnostic it cleared and any new diagnostics. Keep both the checkout and its lockfile untouched.

**Engine.** Start with one direct npm dependency that ships TypeScript declarations, one lockfile format, and one validated compiler version range. Proposed local invocation: `repolab upgrade . --package zod --from <exact-version> --to <exact-version>`. Verify the installed or locked baseline and honor the consumer's module resolution and export conditions. Use a trusted, pinned distribution of the consumer’s supported TypeScript compiler to produce the diagnostics. Use the Rust graph to connect each diagnostic to reachable entry points. Record both tool versions. Compare two isolated compiler hosts on the same consumer snapshot, with the same config and compiler. Use pinned package artifacts with recorded integrity. Record the dependency closure for each side and disclose any transitive differences. Put newly introduced diagnostics in a separate group from pre-existing ones. Attribute a finding to a package API only when its source usage and declaration evidence support the link. Report unmatched new errors for investigation. Show “incomplete” when either side fails to resolve or exceeds budget. Even a clean comparison covers only the checked TypeScript surface. Runtime semantics require separate evidence.

**Sharing.** Generate a Markdown release-note link containing only public package identity and exact versions. Its landing page includes the example and a copyable local command without asking the maintainer to index consumer repos. Hosted analysis takes explicitly selected public inputs. Local analysis keeps private source and findings on-device and works offline once all pinned artifacts are available. Separate publisher links from consumer report URLs. Treat package contents and repository configs as data. Resolve artifacts from approved sources, enforce extraction and compute limits, and disable install scripts, compiler plugins, project builds and repository commands. Reuse the existing analyzer, source viewer, report format and patch overlay.

**Release checks.**

- Build the public demo with two pinned Zod versions and a small TypeScript app. One signup schema uses the removed `required_error` option through a locally re-exported Zod import. A second route uses an API supported in both versions. Confirm the old compiler run accepts the first call, the new run flags the exact option, and the second route receives no finding. Apply a fixture migration in the overlay and verify that the diagnostic clears on a fresh run. Use the [Zod migration guide](https://zod.dev/v4/changelog) to choose and explain the change. Record the actual versions, declaration locations and compiler outputs.
- Test a pre-existing unrelated compiler error, a missing package declaration and a mismatched baseline version. The first stays outside the new-diagnostic count. The other two must surface an incomplete comparison. Compare normalized findings against independent clean TypeScript runs.
- From a fresh browser, open a release-note link, see the real example, and reach the affected consumer line without an account. Verify the same finding locally and check that requests and public links contain no private consumer paths, source or findings. Have three developers unfamiliar with the fixture identify the affected route and verify a fix. Record completion and time to the first correct finding. Use observed results to improve the demo before promoting it.

## v1.0 release gate

Use a fresh machine or clean CI environment to verify packaged CLI and web setup, supported GitHub/local/ZIP inputs, every advertised provider and SDK, graph queries and exports, streaming explanations, docs, chat, public Markdown/MCP, the two video outputs, and every flagship review acceptance case including a code-only change, stale test evidence, and a patch introducing a second violation. Run the Upgrade Check release-link and local migration cases against the pinned package artifacts. Verify local map and diff use with zero provider keys. Test scope bounds, malformed inputs, storage and visibility boundaries, cancellation, and deployment recovery. Use pinned fixture repositories and independent expected graph results. Include a positive case, a negative case, and an incomplete-data case for rules and impact claims. Record real runtimes, memory, and limits on stated reference hardware. Ship install instructions, sample reports, a compatibility matrix, license and notices, contribution guide, and release checks. Report capability evidence and blockers for the requested milestone. Treat the Go runner and dependency failure labs as a separate v2 plugin for explicitly trusted local targets.

## v0.1 build prompt

> Implement RepoLab v0.1 from the v0.1 scope, architecture, and release gate in this file. Build a first-party Rust crate with Oxc for JS/TS/JSX/TSX analysis, expose it through a Node-API binding, and ship a TypeScript CLI and React browser explorer that consume its results. Implement dependency graph construction, revision diffs, forbidden-import evaluation, and cycle detection in Rust. Use the TypeScript compiler for module resolution against each Git snapshot. Support an interactive map, searchable file tree and dependency graph, and a source-linked comparison of two Git revisions. Implement the forbidden-import and new-cycle checks in report-only mode. Generate both worked examples from real Git histories, with inline reasons and usable Mermaid and PNG exports of each diff. Verify the clean-install workflow and document tested limits. Finish v0.1 before starting CI policy, ownership, runtime execution, or other later releases.

### Scope and entry points

- **Map and Explore.** Open a local repository with a single CLI command. Show an architecture overview grouped by directory or package, a searchable file tree and symbol/module lookup, and a syntax-highlighted source viewer. Select a node or an edge to see files, direct incoming/outgoing dependencies, and supporting lines. Ship clear status for excluded files, unsupported syntax, and unresolved imports.
- **Compare.** Select two Git revisions of the same repository. Resolve both to immutable commit IDs. Show added and removed modules and dependency edges with stable layout where feasible. Keep the changed neighborhood readable by default. Provide source evidence and an accessible list of changes. Preserve the selected snapshot across navigation.
- **Explain.** Evaluate a declared boundary rule and a new-cycle rule with one deterministic evaluator. Show results as review evidence in v0.1. A rule violation leaves the report usable and does not enforce merge policy in this release.
- **Share.** Export the selected diff as Mermaid text and a downloadable PNG. Ship two browsable example reports produced by the actual CLI. Generate static demo assets that can be published without an analysis server. The demo has direct links to both examples and identifies its real fixture revisions.

Proposed CLI interface, to be tested from the packaged release:

```text
repolab open <local-repository>
repolab diff <base-ref> <head-ref> [--repo <path>] [--rules <path>] [--out <directory>]
```

Choose a verified npm package name and document the real one-command invocation after publication. Before publication, verify installation from a packed tarball on a clean supported Node environment. A user can analyze a GitHub repository from a local clone. Implement repository URL intake in v0.5. The PR view initially compares local or CI snapshots. Add direct PR comparison links with the v0.9 review bundle for public, analyzed revisions when the hosted profile supports them.

### Technical foundation

Use a supported Node LTS version, TypeScript, and a small CLI with a bundled browser viewer. Use a Cargo workspace with a `repolab-core` crate for analysis and a thin `repolab-node` crate for the Node-API binding. Give the CLI, hosted API, and SDKs a shared versioned report format. The viewer reads the report, including in offline HTML exports. Use React, Vite, and an interactive graph component with a deterministic layout for the viewer. Pin versions and commit the lockfile. Prefer file-based reports and a loopback-only viewer for v0.1. Add storage or services only when a shipped workflow needs them.

#### Rust implementation and release checks

1. **Extract syntax in Rust.** Given repo-relative paths and immutable source bytes, use Oxc to produce import and re-export specifiers, relation kinds, and source spans. Preserve diagnostics for files that only partially parse. Include fixtures for multiline imports, JSX/TSX, type-only references, and Unicode preceding an import. Define byte offsets in the report and test their conversion to the browser’s source coordinates.
2. **Resolve against the correct revision.** Batch extracted specifiers into the Node adapter. Have the TypeScript compiler resolve each one using that revision’s files, configuration, and supported resolution mode. A base snapshot must never borrow the current checkout’s alias settings. Return resolved targets and explicit unresolved states to Rust. Exchange compact records at the native boundary and keep syntax trees inside the crate.
3. **Build and compare graphs in Rust.** Use stable, repo-relative module identities and deterministic ordering. Group duplicate imports into a single relationship while retaining each supporting span. Compute added and removed relationships, cycle membership and a reproducible cycle path, and evaluate forbidden imports. Cover a cycle that existed at base, a newly introduced cycle, a removed edge, and a resolution target changed by a config edit alone. Use the same engine when a later release analyzes a patch overlay.
4. **Ship the actual native path.** Build precompiled Node-API packages for each advertised OS and architecture. Install the packed CLI on clean machines without a Rust toolchain. Exercise the normal map and diff commands and verify the report records the Rust engine version. Document the source build for contributors and give actionable errors for missing or incompatible binaries. Run Cargo tests and packaged CLI integration tests in CI.
5. **Measure the user-visible result.** Benchmark cold and warm time to the first usable diff and peak memory on pinned small, medium, and large repositories. Record hardware, tool versions, cache state, and commands. Compare resolved edges and source spans against independent expected outputs. Use published measurements to support any performance claim.

The first parser supports JS/TS modules including JSX and TSX, relative imports, static exports, and the documented local alias subset. Record type-only edges as a distinct kind and document whether a rule includes them. Identify unresolved, dynamic, and unsupported references. Ignore generated files, vendored code, dependencies, binary files, secrets, and excessive inputs by default. Treat workspace and Git snapshot input as data. Never execute repository scripts, package installs, Git hooks, build config, or plugins. Prevent path and symlink escapes and use controlled Git argument arrays.

Use one graph per immutable snapshot. An edge points from importing module to imported module and carries a relationship type, resolution state, source path, content identity, and line range. Store revision, analyzer version, config fingerprint, completeness, and source reference. For public repository source, generate exact commit permalinks when origin identity is verified. For local or private code, link to the scoped local viewer. Keep repository content private by default and preview included source when exporting a shareable report.

Use stable relative module identity across revisions. Apply verified rename mappings if available and expose ambiguous matches. Compare comparable scopes and analyzer versions. Distinguish changed file contents from changed architecture edges. Represent parsed relationships as static evidence and explain uncertainty where graph coverage is incomplete.

### Two worked examples and the rule explanation

Ship two separate Git histories or independently reproducible base/head pairs. Use the same analysis, diff, export, and rule paths used on any supported repository.

| Worked example | Base and head | Expected result |
| --- | --- | --- |
| **Forbidden import** | The base checkout UI calls an API module. The head adds a direct import from a database module. | The diff shows the new UI-to-database edge. The boundary rule points to the exact import and explains which dependency is forbidden. |
| **New dependency cycle** | The base contains an acyclic chain A → B → C. The head adds C → A. | The diff highlights the closing edge and shows the complete cycle with a source reference for every step. |

Use a small versioned declarative rule format with stable rule IDs. Support `forbid_import` with explicit importer/imported path selectors and `no_new_cycles` for the supported resolved import graph. Use strongly connected components to identify new or expanded cyclic groups, including new self-loops. An already cyclic group that shrinks stays existing for this rule. Emit a stable cycle witness containing a new edge when evidence permits. Define how renames and type-only edges are handled. Avoid claiming full graph coverage when the input is incomplete.

A finding has a rule ID, status, human explanation, source references, and affected edge or witness. Show a short **why** label alongside the highlighted edge, with expanded details on hover, focus, or click. A screenshot of the diff must communicate the finding without opening a second report. Example wording for the first fixture is “Checkout UI imports the database layer directly.” For the second, “C now imports A, closing A → B → C → A.” Generate the explanation from the matched rule and real graph evidence. Make the reason keyboard accessible and visible in exported review views.

### Diff exports

Copy Mermaid and download PNG from the **currently selected diff view**, including its visible neighborhood and filters. Export the base/head identifiers, added/removed labels, legend, and relevant rule reasons. Where possible include file and line labels. Keep the full-map export separate in the UI. Render using escaped labels and bounded dimensions. PNG is a static view and includes a readable source reference for the highlighted issue. Verify the Mermaid parses and the PNG is nonempty, legible, and shows the same changed edges and reason as the live view. Sanitize filenames and untrusted labels in the viewer and exports.

### v0.1 release gate

- Build both Rust crates and pass the native packaging, graph correctness, source span, and end-to-end checks above. Generate both worked examples through the installed CLI and Rust binding.
- Install the packed CLI into a clean environment. Open a supported repo, search a module, follow an edge to the exact source, and compare two commits without a model key or container runtime.
- Regenerate both worked examples from real Git objects with the packaged evaluator. Verify the correct edge and source line for each result. Also verify a clean diff, an existing cycle, an unresolved import, and a comparison with no changed dependencies.
- Open both static examples in a browser. Inspect the inline why label by keyboard and pointer. Copy Mermaid, download PNG, and verify each export reflects the selected diff.
- Record the tested Node/platform range, parser coverage, install commands, and actual test results. Publish sample artifacts only through the authorized release process. Keep an honest example link or local demo command in the README.

## v0.2 build prompt

> After v0.1 passes, implement v0.2 using its analyzer, reports, and rule evaluator. Add a read-only GitHub Action, independently represented severity and evidence, explicit enforcement for approved rules, candidate rule suggestions, a legacy baseline, and narrowly scoped ignores. Demonstrate adoption on a fixture with existing violations and show that a new confirmed blocking violation fails the check. Complete the v0.2 gate before starting README automation.

### PR workflow

Run the same engine against explicit Git revisions. In PR CI, compare the PR head with its merge base for code changes and record both exact SHAs. Load enforcement policy, ignores, and the approved baseline from the trusted base branch revision. Record that policy revision separately. A PR's proposed policy edits can be displayed for review and cannot silently lower the gate applied to that PR.

Ship a version-pinned GitHub Action or example workflow triggered by `pull_request`. Use minimal read permissions, a pinned tool, no target dependency installation, and static analysis of target code as data. Keep private artifacts under repository access controls. Emit a concise job summary and downloadable report with revision IDs, a scoped diagram, new dependency edges, rule explanations, and source links. Preserve the report when the check fails. Automatic comments and write credentials are outside this Action.

### Severity, evidence, and suggestions

Separate these dimensions in the data and UI:

| Dimension | Initial values | How to use it |
| --- | --- | --- |
| Severity | `blocking` or `advisory`, displayed as “Blocking” or “Worth a look” | Comes from an approved rule configuration. |
| Evidence | `confirmed` or `incomplete` | Indicates whether the available graph and source establish the finding. Use explicit limitations instead of numeric confidence. |
| Origin | `approved_rule` or `candidate_rule` | Candidate suggestions are stored and shown separately from enforced findings. |
| Lifecycle | `new`, `existing`, `resolved`, with separate baseline/ignore disposition | Supports review and legacy adoption. |

Only a new, confirmed, unsuppressed blocking violation of an approved rule fails the policy check by default. Report incomplete analysis distinctly from success or confirmed policy failure. Document stable CLI exit codes for policy failure, operational failure, and an explicitly configured strict incomplete-analysis mode.

`repolab suggest-rules` proposes a few actionable boundaries based on stable module groups and observed imports. Include the source evidence, assumptions, unresolved coverage, and a reviewable config snippet. A suggestion stays advisory until a maintainer explicitly approves and commits it. Observing no imports in a snapshot is evidence about that snapshot. Explain the supported scope before suggesting a permanent architectural boundary.

### Baselines and ignores

Support separate, versioned files with examples and schema validation:

- **`.repolab/baseline.json`** records approved existing findings from a documented baseline revision. Use stable fingerprints derived from rule identity and normalized edge or cycle evidence, not line number alone. Include analyzer/policy compatibility metadata. Generate or refresh it with an explicit command, show the proposed diff, and keep new head findings out of the baseline unless a maintainer reviews them.
- **`.repolab/ignore.yml`** scopes intentional exceptions to a rule and specific edge or path pattern. Include a reason and support an optional expiry. Report matched, expired, and unmatched entries. Keep ignore behavior distinct from scan exclusions. Suppressed findings remain inspectable, and suppression does not alter the underlying dependency graph.
- Compare base and head under the same trusted config. Report new, existing, resolved, baselined, and ignored counts separately. Default the PR view to new unsuppressed findings while allowing expanded review of the rest. Surface incompatible baselines and unknown matches. Avoid hiding expanded cycles or new boundary crossings under a legacy fingerprint.

### v0.2 release gate

- A fixture starts with legacy violations and adds one new confirmed blocking violation. The job summary separates those findings and retains the report when the Action exits with a policy failure.
- A clean PR and a PR with only legacy debt finish without a blocking result. An advisory, incomplete, or proposed rule alone never becomes a confirmed violation.
- Verify narrow and expired ignores, baseline regeneration, a proposed policy edit on the head, and an incompatible/incomplete comparison. Verify an ordinary fork PR can produce the report with read permissions.
- Reproduce the same findings with the local CLI and CI on the exact same snapshots and config.

## v0.3 build prompt

> After v0.2 passes, implement a living README diagram from the existing static graph. Provide an explicit generation command and a read-only CI drift check. Update a marked generated block or a separate tracked asset, preserving surrounding prose. Keep output stable for unchanged source/config. Explain drift and print the regeneration command. Verify a source change makes the check fail and regeneration makes it pass.

Use the existing export pipeline. Keep generated docs out of analyzer inputs where needed to avoid self-induced churn. Start with a reviewable patch. The v0.9 agent map and drift check reuse this mechanism. Put generated guidance inside a designated block and preserve existing `AGENTS.md` or `CLAUDE.md` instructions.

## v0.4 build prompt

> After the README workflow passes, extend review with ownership, potential impact, and a copyable PR comment. Reuse the same snapshot, graph, diff, and report. Keep all three as review surfaces over existing evidence.

1. **Ownership-aware diagrams.** Read CODEOWNERS from the PR base revision. Apply GitHub's supported location precedence, case-sensitive pattern matching, and last matching rule. Color or filter by owner, support multiple and mixed owners, and keep unmatched paths visible. Show the matching path pattern and the source line. Describe these as declared owners. Use an explicit coverage note for unsupported or malformed patterns, and distinguish declared owners from actual reviewer assignment or permissions.
2. **Blast radius.** From a changed module, traverse reverse dependency edges toward supported entry points. Rank results by shortest graph distance with deterministic tie breaking. Show a source-linked witness path and the snapshot in which it exists. Handle cycles with visited tracking. Bound large traversals and show truncation. Label results as potential static impact and show unresolved graph coverage. For removed dependencies, keep any base-only impact identifiable.
3. **Copy PR comment.** Add a Markdown block and a copy/download affordance to the job summary or report. Include the compared revisions, the changed edges, rule reasons, relevant source links, and an artifact link where available. Escape user-derived Markdown and avoid accidental mentions. A human chooses where to paste it. Reuse the Action's read-only setup.

**Release gate:** verify overlapping CODEOWNERS patterns with multiple owners, exact case and base-branch behavior. Verify a branching graph with a cycle and several entry points ranks impact paths correctly and reports partial analysis. Paste the generated Markdown into a test PR manually and verify its formatting, links, and usefulness.

## v2 runtime plugin

Use Go for the supervisor of explicitly trusted local runs. Begin with one reproducible fixture for failure and recovery. Validate the manifest, versioned IPC, Docker isolation and cleanup, OpenTelemetry evidence, and bounded Toxiproxy dependency failure. Record baseline and fault outcomes against exact fixture and source identities. Keep the static product independently installable. Use the earlier runtime specification for further detail when implementing this milestone.

## Shared release requirements

Use original implementation and UI. Attribute GitDiagram and GitVizz in the project docs and verify the license for any reused component at its revision. Maintain public documentation for supported inputs, architecture, deterministic rules, and known limitations. Include a license, contribution guide, and reproducible demo instructions.

Treat repo text, configuration, source labels, and report payloads as untrusted input. Bound analysis and rendering, validate paths and report data, escape outputs, and protect loopback endpoints. Track incomplete analysis explicitly. Report local paths and source only within the intended audience. Verify the packaged CLI and viewer, edge/source resolution, cycle and boundary cases, and the current release's genuine end-to-end workflow. Record actual execution and blocked checks. Keep installation and release commands tied to verified versions and artifacts.

## References

- GitDiagram repository features, source links, hosted access, MCP, and media. https://github.com/ahmedkhaleel2004/gitdiagram
- GitVizz web app, provider setup, and component licenses. https://github.com/adithya-s-k/GitVizz
- GitVizz core library methods, source adapters, and exports. https://github.com/adithya-s-k/GitVizz/blob/main/gitvizz/README.md
- CodeBoarding architecture-based PR review. https://github.com/CodeBoarding/CodeBoarding
- AppMap runtime comparison context. https://github.com/getappmap/analyze-action
- GitNexus graph-based change and impact context. https://github.com/abhigyanpatwari/GitNexus
- dependency-cruiser affected-module workflow examples. https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md
- GitHub fork workflow permissions and trust boundaries. https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
- GitHub CODEOWNERS matching and precedence. https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners
