# RepoLab

**Understand code. Prove your fixes.** Start with the checkout demo or open your own snapshot. [Walk through all three workflows](./docs/workflows.md).

| Workflow | What you can do |
| --- | --- |
| **Understand** | Explore the architecture diagram and dependency graph, ask questions in Chat, or use Trace to connect a screenshot label to source and import evidence. |
| **Experiment** | Compare designs in Change Lab, coordinate tasks in Work Radar, simulate failures in Blackout, preview selective undo in Layers and test releases in Handoff. |
| **Debug and learn** | Reduce a failing journey in Rescue, try a historical change in Rewind and run Proof of Fix against a candidate build. |

Try **Handoff → Test transition → Reduce first failure → Reproduce and reduce → Check in Proof of Fix → Verify fix** in the checkout example. The example uses a built-in simulation. For real browser sessions, use the [opt-in local CLI](./docs/workflows.md#handoff) with trusted test servers and import the results. Studio never executes repository source.

**RepoLab** is an open-source workspace for rehearsing failures and planning code changes. Use **Blackout** to simulate a broken module, compare fallback locations and trace a set of symptoms back to possible causes. Challenge a teammate to solve a mystery generated from the same snapshot. **Parallel Work Radar** maps how planned tasks interact, and **Change Lab** compares refactoring alternatives before implementation.

[![Blackout traces a simulated failure from money.ts through payments and the order service to the API and checkout screen.](./docs/blackout.png)](./docs/blackout.md)

Open a Git repository, directory, ZIP archive or public or private GitHub project. Explore JS/TS/JSX/TSX, Python and notebook dependencies, compare immutable Git revisions, and follow changes to source lines and rule findings. Local analysis works offline without an account or model key.

> **Status:** Milestones **v0.1 – v1.0** implemented and verified locally (`win32-x64`), plus the optional **v2 Go runtime plugin scaffold** (`plugins/repolab-runtime`). External host prerequisites (`ffmpeg`, cloud LLM/TTS keys, and `go`) are documented cleanly in [docs/v1.0-release-gate.md](./docs/v1.0-release-gate.md). The npm package name `repolab` is provisional until published to the npm registry.

## Open RepoLab Studio

From the repository root, use Node 24, npm and the existing Rust toolchain. After the initial build, only the last command is needed to start the web app.

```sh
npm ci
npm run build
npm start
```

Visit [localhost on port 4180](http://127.0.0.1:4180/). Click a file in the checkout example and choose **Try Blackout** to follow the simulated failure. **Solve a mystery** starts a case with a hidden origin. **Try checkout demo** opens the architecture diagram. All three use six TypeScript files and work offline without a model key.

Paste a GitHub URL or `owner/repo`, enter a branch, tag or commit, or upload a ZIP. Choose **Private** before analyzing a GitHub repository to keep it out of the public index. Token and GitHub login requests always create private snapshots.

To enable local paths and retain snapshots across restarts on a trusted machine, use `npm start -- --allow-local --db .tmp/studio.sqlite`. Keep local intake on loopback. Anyone with access to that service can request a directory on the server. The default database is in memory. Private views require the original session cookie, even with a persistent database.

- **Blackout** replays a hypothetical failure through the import graph. Compare fallback locations, jump to import lines, diagnose affected and clear files, or play a repeatable mystery on your own repository. The simulation models one failure and does not run source. See [Blackout usage and limits](./docs/blackout.md).
- **Diagram** groups the analyzed files into up to 34 components. Click a component and then a file to inspect the source. The diagram draws up to 72 arrows and lists the remaining connections below it. Copy Mermaid, download a PNG, or copy a README image link for a public GitHub repository.
- **Graph** and **List** show file-level dependencies. Filter by relationship, group or language, search files and exported symbols, or select path endpoints and click into the import evidence. **Tools** includes graph downloads and review utilities.
- **Context** builds a Markdown pack and JSON manifest from selected files, folders, symbols and graph neighbors. The budget estimates one token per four characters. **Docs** generates architecture, entry point, module and onboarding references, with an optional AI summary. Check for changes against recent saved snapshots.
- **Chat** sends follow-up questions with conversation history and links answers to validated line ranges. Choose a provider under **AI settings**. A personal key is sent through the running server to the provider for that request. Use a trusted deployment. AI generation sends repository context to the configured model. Successful AI diagrams are saved with the snapshot and inherit its visibility. The analyzed map remains available independently.
- **Video** creates a captioned walkthrough in two aspect ratios. Set `REPOLAB_FFMPEG_PATH` or put FFmpeg with libass and libx264 on PATH. Narrated renders send scene text to ElevenLabs (`ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID`) or OpenAI (`OPENAI_API_KEY`, optional `REPOLAB_TTS_MODEL`). Silent renders skip speech services. Missing prerequisites leave captions available.
- **Change Lab** compares up to four proposed dependency designs with the existing snapshot. Inspect affected files and entry point candidates, check a transitive isolation boundary, and find cycle regressions before implementing a refactor. Download a source-linked decision brief and a plan pinned to the analyzed snapshot. No model key is required. The graph preview leaves source files unchanged and does not execute tests. See [Change Lab usage and limits](./docs/change-lab.md).
- **Parallel Work Radar** compares declared edit scopes for up to 12 tasks. Inspect shared files, dependency handoffs and common consumers, then organize work into advisory batches and download developer or agent task briefs with bounded source context. Saved task boards are pinned to a snapshot. No tasks or agents are executed. See [Work Radar usage and limits](./docs/work-radar.md).

Use `/browse` for search and star filters, `/videos` and `/reels` for published explainers, and `/mcp` for connection instructions. Direct GitHub links use `/owner/repo?ref=main`. Published maps also provide `/owner/repo.md`, `/owner/repo/diagram.png` and `/owner/repo/video`. Share links pin the source snapshot. README pictures use the latest published diagram and require a server reachable by the reader.

## Key v0.1 Capabilities

- **Rust + Oxc Syntax Extraction (`repolab-core` & `repolab-node`)**: Extracts ES module imports, type-only imports (`import type`, `import { type ... }`), side-effect imports, re-exports, CommonJS `require(...)`, `import x = require(...)`, static/dynamic `import(...)`, exported symbols, and partial-parse diagnostics with exact UTF-8 byte offsets, UTF-16 offsets, and 1-based line/column spans.
- **Snapshot-Isolated TypeScript Resolution**: Resolves extracted specifiers via the TypeScript compiler API against an in-memory virtual filesystem of each immutable Git commit (`git ls-tree` + `git cat-file --batch`), ensuring base revisions never borrow the working tree's `tsconfig.json` or alias configuration.
- **Deterministic Graph, Cycle & Rule Evaluator**: Groups duplicate imports into single edges with all supporting spans, computes added/removed edges and module changes, detects new/expanded/existing/shrunk/resolved strongly connected components via Tarjan's SCC, and evaluates `forbid_import` and `no_new_cycles` in report-only mode.
- **Interactive React Explorer & Exports**: Browse the searchable file/symbol tree, inspect syntax-highlighted source with exact line highlights, inspect inline **WHY** badges on violated or cycle-closing edges by keyboard or pointer, and export the selected diff view (or full map separately) as Mermaid and PNG.

## Local Demo & Quickstart

Explore the two static worked examples generated directly from real Git histories by the RepoLab CLI:

- [`examples/index.html`](./examples/index.html) — Landing page linking to both worked examples:
  - **Forbidden Import**: [`examples/forbidden-import/index.html`](./examples/forbidden-import/index.html) (`no-ui-to-db`: *"Checkout UI imports the database layer directly."*)
  - **New Dependency Cycle**: [`examples/new-cycle/index.html`](./examples/new-cycle/index.html) (`no-new-cycles`: *"c.ts now imports a.ts, closing a.ts → b.ts → c.ts → a.ts."*)

To regenerate the static examples from source:

```bash
npm install
npm run build
node fixtures/generate-examples.mjs
```

### CLI Usage

```text
repolab open <local-repository-or-dir-or-zip> [--ref <git-ref>] [--github <owner/repo>] [--token-env <var>] [--out <directory>] [--port <port>] [--no-browser] [--no-serve]
repolab serve [--host <127.0.0.1>] [--port <port>] [--db <sqlite-path>] [--allow-local]
repolab blackout [<repo>] [--origin <file> [--shield <file>] | --scenario <request.json>] [--ref <ref>] [--json] [--out <file>]
repolab radar [<repo>] [--tasks <tasks.json> | --document <board.json>] [--ref <ref>] [--include-type-only] [--json] [--out <file>]
repolab plan [<repo>] [--focus <file> [--boundary <file>] [--scenarios <plans.json>] | --document <plan.json>] [--ref <ref>] [--include-type-only] [--json] [--out <file>]
repolab diff <base-ref> <head-ref> [--repo <path>] [--rules <path>] [--baseline <path>] [--ignore <path>] [--policy-ref <ref>] [--enforce] [--strict-incomplete] [--summary <file>] [--pr-comment <file>] [--artifact-url <url>] [--out <directory>] [--open]
repolab suggest-rules [<local-repository>] [--ref <git-ref>] [--rules <path>] [--out <file>] [--json]
repolab baseline generate [<local-repository>] [--ref <git-ref>] [--rules <path>] [--out <file>] [--write]
repolab readme generate [<local-repository>] [--ref <git-ref>] [--target <file>] [--asset <file>] [--write]
repolab readme check [<local-repository>] [--ref <git-ref>] [--target <file>] [--asset <file>]
repolab context-pack [<local-repository>] [--ref <git-ref>] [--focus <file>] [--folders <a,b>] [--symbols <a,b>] [--budget <tokens>] [--out <dir>]
repolab docs generate [<local-repository>] [--ref <git-ref>] [--scope <repo|module>] [--module <path>] [--out <dir>]
repolab export <source> --format <json|graphml|csv|html> [--ref <git-ref>] [--out <file-or-prefix>]
repolab mcp [--repo <dir>] [--ref <git-ref>]
repolab video <source> [--ref <git-ref>] [--out <dir>] [--ffmpeg <path>] [--allow-silent]
repolab review <base-ref> <head-ref> [--repo <path>] [--evidence <file>] [--enforce] [--out <dir>]
repolab overlay <base-ref> <head-ref> --patch <unified-diff-file> [--repo <path>]
repolab rule-test [<local-repository>] [--rules <file>] [--head-rules <file>]
repolab bundle <base-ref> <head-ref> [--repo <path>] [--minimize] [--out <dir>]
repolab timeline <ref1,ref2,...> [--repo <path>]
repolab agent-map <base-ref> <head-ref> [--repo <path>] [--target AGENTS.md] [--write|--check]
repolab upgrade [<repo>] --package <pkg> --from <ver> --to <ver> [--from-pkg <dir>] [--to-pkg <dir>] [--out <dir>]
```

### Exit Codes (with `--enforce`)

- `0`: Policy passed (no new confirmed unsuppressed blocking violation of an approved rule)
- `1`: Operational failure or incompatible `.repolab/baseline.json` / config
- `2`: Blocking policy violation detected
- `3`: Partial/incomplete analysis under explicit `--strict-incomplete`

Examples:

```bash
# Open the interactive explorer for HEAD on a loopback HTTP server (127.0.0.1)
repolab open .

# Compare two Git revisions and write report.json, index.html, diff.mmd, and diff.png
repolab diff main feature/checkout --repo . --rules .repolab/rules.json --out ./repolab-report --open
```

### Installing from the Packed Tarball (No Rust Toolchain Needed)

```bash
npm --workspace=packages/repolab run build
cd packages/repolab
npm pack
# In a clean consumer directory (Node >= 20):
npm install ./repolab-0.1.0.tgz
npx repolab --version
```

## Declarative Rules Format (v0.1)

By default, RepoLab loads `.repolab/rules.json` (or `repolab.rules.json` or `--rules <path>`), falling back to `no_new_cycles` if no rules file is present:

```json
{
  "version": "1",
  "rules": [
    {
      "id": "no-ui-to-db",
      "type": "forbid_import",
      "from": ["src/ui/**"],
      "to": ["src/db/**"],
      "includeTypeOnly": false,
      "reason": "Checkout UI imports the database layer directly."
    },
    {
      "id": "no-new-cycles",
      "type": "no_new_cycles",
      "includeTypeOnly": false
    }
  ]
}
```

## Parser Coverage & Tested Limits (v0.1 – v1.0)

- **Supported languages & frameworks**: JS/TS (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.d.ts`, `.d.mts`, `.d.cts`), Python (`.py`, `.pyi` via Tree-sitter `0.25.x`), Jupyter notebooks (`.ipynb`, bounded cell extraction), plus framework signal recognition for Next.js (App/Pages Router, `'use client'`/`'use server'`), React, Express, FastAPI, Flask, and Django.
- **Type-only edges**: Recorded separately (`isTypeOnly: true`, `import_type` / `reexport_type`). Excluded by default from `forbid_import` and `no_new_cycles` unless `includeTypeOnly: true` is set in the rule.
- **Safety & exclusions**: Repository code is treated strictly as inert data (never executes scripts, installs, hooks, or plugins). Excludes `node_modules`, `.git`, build outputs, symlinks (`120000`), submodules (`160000`), binaries, secret files (`.env*`, `*.pem`, `*.key`, etc.), files over `1 MiB` (`2 MiB` raw / `500` cells cap for `.ipynb`), ZIP bounds (`50 MiB` compressed / `80 MiB` uncompressed / `20,000` entries, zip-slip rejection), and caps source files at `10,000` per snapshot.
- **Known host / external prerequisites**:
  - Live external SaaS LLM/TTS API tests require provider keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `ELEVENLABS_API_KEY`); offline deterministic maps and local wire-protocol mock verification pass with zero keys.
  - Native `.mp4` transcoding requires `ffmpeg` installed on `PATH`; `v2` Go supervisor compilation requires `go >= 1.22`.
  - Precompiled native binaries have been locally built and verified on `win32-x64-msvc`; Linux and macOS precompiled `.node` artifacts require CI matrix builds (configured in [.github/workflows/ci.yml](./.github/workflows/ci.yml)).

## Documentation & Attributions

- Full specification & roadmap: [docs/spec.md](./docs/spec.md)
- Reference parity checklist: [docs/reference-parity.md](./docs/reference-parity.md)
- Compatibility matrix: [docs/compatibility-matrix.md](./docs/compatibility-matrix.md)
- Self-hosting & privacy guide: [docs/self-hosting.md](./docs/self-hosting.md)
- MCP setup guide (Claude Code, Codex, Gemini CLI, Cursor): [docs/mcp-setup.md](./docs/mcp-setup.md)
- Release gates: [v0.1](./docs/v0.1-release-gate.md), [v0.2](./docs/v0.2-release-gate.md), [v0.3](./docs/v0.3-release-gate.md), [v0.4](./docs/v0.4-release-gate.md), [v0.5](./docs/v0.5-release-gate.md), [v0.6](./docs/v0.6-release-gate.md), [v0.7](./docs/v0.7-release-gate.md), [v0.8](./docs/v0.8-release-gate.md), [v0.9](./docs/v0.9-release-gate.md), [v1.0](./docs/v1.0-release-gate.md)
- Source build & contribution guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- License: [MIT](./LICENSE)
- **Design attributions**: RepoLab is independently implemented with original code and UI, inspired by the documented user workflows of [GitDiagram](https://github.com/ahmedkhaleel2004/gitdiagram) (MIT) and [GitVizz](https://github.com/adithya-s-k/GitVizz) (web apps AGPLv3, core library Apache 2.0).
