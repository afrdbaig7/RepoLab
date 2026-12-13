# RepoLab Reference Parity Matrix

This checklist tracks RepoLab's full-parity implementation against the pinned upstream references and RepoLab's own additions in [docs/spec.md](./spec.md).

## Reviewed Upstream Commits & Licensing

| Upstream Project | Repository | Pinned Commit | Documented License |
| --- | --- | --- | --- |
| **GitDiagram** | https://github.com/ahmedkhaleel2004/gitdiagram | `ea997a718469dedcbe3419181acb4187eb9ab9ac` | MIT |
| **GitVizz** | https://github.com/adithya-s-k/GitVizz | `1869369b6af0878f136d758cd756666360438f58` | Web apps: AGPL-3.0 (`backend/LICENSE`, `frontend/LICENSE`); Core library (`gitvizz/`): Apache-2.0 (`gitvizz/LICENSE`, note sub-README badge states MIT) |

> **RepoLab Clean-Room Policy:** RepoLab is independently written in Rust (`repolab-core` / `repolab-node`) and TypeScript/React (`packages/repolab`, `packages/viewer`). No AGPLv3 upstream code is copied.

---

## Upstream Documented Feature Inventory (Pinned Baseline)

### GitDiagram (`ea997a71`)
- **Public web routes / shortcuts**:
  - `https://gitdiagram.com/<owner>/<repo>` (URL shortcut replacing `hub` with `diagram`)
  - `https://gitdiagram.com/<owner>/<repo>.md` (Markdown architecture view)
  - `https://gitdiagram.com/<owner>/<repo>/video` and `https://gitdiagram.com/videos` (explainer video gallery — *marked early access / off by default via `VIDEO_EXPLAINER_ENABLED=1`*)
  - `https://gitdiagram.com/mcp` (remote unauthenticated streamable HTTP MCP server; CLI configs for Claude Code, Cursor, Codex, Gemini CLI, VS Code, Copilot CLI)
- **User-facing workflows**:
  - Public & private GitHub repo analysis (PAT via header "Private Repos")
  - AI diagram generation + streamed explanation (OpenAI / OpenRouter / Anthropic keys)
  - Clickable diagram nodes jumping to files/directories; PNG & Mermaid copy/export
  - ~1-minute narrated landscape & vertical (9:16) MP4 videos with burned-in captions *(preview/early access)*

### GitVizz (`1869369b`)
- **Web App (`backend/` FastAPI + `frontend/` Next.js 14)**:
  - Analyze GitHub repos (public/private PAT, GitHub OAuth / GitHub App)
  - Interactive dependency graph + graph search, code viewer, chat with repository (OpenAI, Anthropic, Gemini, Groq, local LLMs on roadmap), LLM context builder, documentation generator, Arize Phoenix observability
  - *Unverified / Future Roadmap items in upstream README*: real-time multi-user collaboration, IDE extensions, mobile apps, enterprise LDAP/SAML, Rust/Swift/Kotlin/Go/SQL/IaC parsers
- **Core Library (`gitvizz/README.md`)**:
  - `GraphGenerator.from_source(source, file_extensions, max_files, ignore_patterns)` for directories, ZIP archives, GitHub ZIPs, `.ipynb` notebooks
  - Languages/frameworks: Python (`.py`, `.ipynb`), JavaScript (`.js`), React (`.jsx`), TypeScript (`.ts`), Next.js (`.tsx`)
  - Exports: `save_json`, `save_graphml`, `save_csv`, `to_networkx`, interactive HTML (`visualize`)
  - `GraphSearchTool` (20 methods): `fuzzy_search`, `filter_by_category`, `find_by_relationship`, `get_neighbors`, `find_paths`, `get_connected_component`, `find_data_flow`, `get_dependency_layers`, `get_high_connectivity_nodes`, `find_anti_patterns`, `find_circular_dependencies`, `find_unused_code`, `find_interface_violations`, `find_similar_structures`, `find_security_hotspots`, `find_test_coverage_gaps`, `find_external_dependencies`, `find_entry_points`, `combine_subgraphs`, `build_llm_context`, `get_statistics`
  - *Preview / Optional*: `MODAL_AVAILABLE` serverless cloud batch execution

---

## Parity Checklist

| ID | Capability | Milestone | Local Implementation | Runnable Fixture & Verification | Status |
| --- | --- | --- | --- | --- | --- |
| **GD1** | Open public GitHub repo by URL or short link (`/<owner>/<repo>`) with ref selection | v0.5 | `service.ts` (`GET /:owner/:repo`), `intake.ts`, `cli.ts` (`repolab serve`) | `test/v05-intake.test.ts` (mocked GitHub API & live route checks) | Implemented |
| **GD2** | Connect private GitHub repo with user-supplied read token; isolate private metadata | v0.5 | `intake.ts`, `service.ts` (session isolation, immediate token scrub, credential clear) | `test/v05-intake.test.ts` (`401`/`403` unauthorized checks, credential removal) | Implemented |
| **GD3** | AI architecture diagram + streamed explanation + deterministic no-key map | v0.6 | `ai-features.ts`, `providers.ts`, `service.ts` (`/ai-diagram`) | `test/v06-ai.test.ts` (deterministic offline + SSE streaming, cancellation, unsupported citation tests via mock provider) | Implemented |
| **GD4** | Bidirectional diagram ↔ source navigation; PNG & Mermaid export (full & diff) | v0.1 / v0.5 | `ArchitectureGraph.tsx`, `SourceViewer.tsx`, `export.ts`, `pngExport.ts` | `test/integration.test.ts`, `examples/` | Implemented |
| **GD5** | Markdown URL (`/<owner>/<repo>.md`) + remote/local read-only MCP | v0.8 | `service.ts` (`/:owner/:repo.md`, `POST /mcp`), `mcp.ts`, `cli.ts` (`repolab mcp`), `docs/mcp-setup.md` | `test/v08-mcp-media.test.ts` (visibility boundary, HTTP MCP, real stdio MCP client subprocess) | Implemented |
| **GD6** | ~1-min captioned landscape & vertical MP4 explainer videos + gallery | v0.8 | `media.ts` (`buildVideoStoryboard`, `renderExplainerVideos`), `service.ts` (`/videos`, `/:owner/:repo/video`), `cli.ts` (`repolab video`) | `test/v08-mcp-media.test.ts` (storyboard/SRT+VTT/PNG 16:9+9:16 + FFmpeg invocation & gallery isolation; live host `ffmpeg`/TTS binary absent) | Implemented (FFmpeg host bin pending) |
| **GV1** | GitHub repos, local directories, ZIP archives, bounded `.ipynb` extraction | v0.5 | `intake.ts`, `notebook.ts`, `git.ts` | `test/v05-intake.test.ts` (equivalence across Git/dir/ZIP + bounds) | Implemented |
| **GV2** | Browse/search file tree, syntax-highlighted source viewer, persistent selection | v0.1 / v0.5 | `FileTree.tsx`, `SourceViewer.tsx`, `syntaxHighlight.ts` | `test/integration.test.ts`, `examples/` | Implemented |
| **GV3** | Interactive dependency graph (exact/fuzzy search, filters, neighbors, shortest paths, accessible list) | v0.1 / v0.5 | `ArchitectureGraph.tsx`, `DiffSummaryPanel.tsx`, `FileTree.tsx`, BFS shortest-path finder | `test/integration.test.ts`, viewer build | Implemented |
| **GV4** | JS, TS, JSX, TSX, Python (Tree-sitter), `.ipynb`, React, Next.js, Express recognition | v0.5 | `repolab-core/src/{extract,python,framework}.rs`, `py-resolver.ts`, `notebook.ts` | `core_tests.rs`, `test/v05-intake.test.ts` | Implemented |
| **GV5** | Multi-turn repo chat with citations (OpenAI, Anthropic, Gemini, Groq, local) | v0.6 | `ai-features.ts` (`chatWithRepository`, `validateCitations`), `providers.ts` | `test/v06-ai.test.ts` (wire protocol tests for all 5 providers + citation rejection) | Implemented |
| **GV6** | LLM context pack builder (Markdown + manifest, budget/truncation) | v0.6 | `context-pack.ts` (`buildContextPack`), `cli.ts` (`repolab context-pack`) | `test/v06-ai.test.ts` | Implemented |
| **GV7** | Deterministic & model-assisted repository documentation with stale detection | v0.6 | `ai-features.ts` (`generateRepoDocs`, `checkDocsStaleness`), `cli.ts` (`repolab docs generate`) | `test/v06-ai.test.ts` | Implemented |
| **GV8** | TypeScript API & thin Python SDK + JSON, GraphML, CSV, HTML, NetworkX | v0.7 | `graph-generator.ts`, `packages/repolab-py/repolab/client.py`, `cli.ts` (`export`, `analyze-json`) | `test/v07-toolkit.test.ts`, `packages/repolab-py/tests/test_sdk.py` | Implemented |
| **GV9** | Full 20+ graph analysis toolkit methods (`GraphSearchTool` parity) | v0.7 | `graph-toolkit.ts` (`RepoLabToolkit`, 21 methods), `repolab/client.py` (`GraphSearchTool`) | `test/v07-toolkit.test.ts`, `packages/repolab-py/tests/test_sdk.py` | Implemented |
| **GV10** | Private remote workflows, GitHub OAuth/App, self-hosting & maintainer tracing | v0.7 | `service.ts` (`/api/auth/github/*`), `observability.ts` (`MaintainerTraceRecorder`), `docs/self-hosting.md` | `test/v07-toolkit.test.ts` (OAuth CSRF/token flow + trace privacy default) | Implemented |
| **RL-v0.2** | PR policy check, severity/evidence/origin/lifecycle, `suggest-rules`, baseline, ignores | v0.2 | `policy.rs`, `suggest.rs`, `action.yml` | `core_tests.rs`, `test/v02-policy.test.ts` | Implemented |
| **RL-v0.3** | Living README diagram & read-only CI drift check | v0.3 | `docs-sync.ts`, `repolab-readme-drift.yml` | `test/v03-readme.test.ts` | Implemented |
| **RL-v0.4** | `CODEOWNERS` ownership, reverse blast radius, copyable PR comment | v0.4 | `ownership.rs`, `impact.rs`, `export.ts` | `core_tests.rs`, `test/v04-review.test.ts` | Implemented |
| **RL-v0.9** | Entry-point review + CI test evidence, source patch overlays, rule examples, bundle, timeline, agent maps | v0.9 | `flagship-review.ts`, `overlay.ts`, `rule-examples.ts`, `bundle.ts`, `timeline-agents.ts`, `cli.ts` (`review`, `overlay`, `rule-test`, `bundle`, `timeline`, `agent-map`) | `test/v09-flagship.test.ts` (two-entry-point checkout/bulk-order walkthrough, stale CI rejection, cycle overlay regression, rule examples, minimized bundle, timeline, agent map drift) | Implemented |
| **RL-v1.0** | Upgrade Check (`repolab upgrade`, Zod demo, release-note link) & v1.0 gate | v1.0 | `upgrade-check.ts`, `service.ts` (`/upgrade`, `/api/upgrade/overlay`), `cli.ts` (`repolab upgrade`) | `test/v10-upgrade.test.ts` (Zod v3->v4 `required_error`, unaffected route, overlay clear, pre-existing/missing-dts/baseline-mismatch, share link) | Implemented |
