# RepoLab

**RepoLab** is an open-source, deterministic repository explorer for code review. Open a local repository, directory, ZIP archive, or public/private GitHub repository, inspect its multi-language dependency architecture (JS/TS/JSX/TSX, Python, `.ipynb`), compare two immutable Git revisions, and follow changed dependencies to their exact source lines and rule findings — offline, with no account or model key required.

> **Status:** Milestones **v0.1 – v1.0** implemented and verified locally (`win32-x64`), plus the optional **v2 Go runtime plugin scaffold** (`plugins/repolab-runtime`). External host prerequisites (`ffmpeg`, cloud LLM/TTS keys, and `go`) are documented cleanly in [docs/v1.0-release-gate.md](./docs/v1.0-release-gate.md). The npm package name `repolab` is provisional until published to the npm registry.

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
