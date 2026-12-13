# Contributing to RepoLab

## Prerequisites (Source Builds)

- **Node.js**: `>= 20.0.0` (verified on Node `v24.18.0`, npm `11.16.0`)
- **Rust toolchain**: `rustc >= 1.92.0` and `cargo` (required to compile `repolab-core` and `repolab-node`)
- **Git**: `>= 2.35` (verified on `2.47.1`)

## Build & Test Workflow

```bash
# 1. Install workspace npm dependencies
npm install

# 2. Build the native Node-API addon, React/Vite viewer, and TypeScript CLI
npm run build

# 3. Run Rust workspace tests + Node integration & packaged tarball tests
npm test

# 4. Regenerate worked static examples
node fixtures/generate-examples.mjs

# 5. Run performance benchmarks
node scripts/bench-v0.1.mjs
```

## Workspace Structure

- `crates/repolab-core` — Pure Rust Oxc parser extraction, graph builder, Tarjan SCC cycle detection, diff engine, and rule evaluator.
- `crates/repolab-node` — Thin `napi-rs` Node-API wrapper exposing `repolab-core` to Node.js.
- `packages/repolab` — TypeScript CLI, controlled Git snapshot reader, virtual TypeScript module resolver, Mermaid/SVG/PNG exporters, and loopback HTTP server.
- `packages/viewer` — React + Vite + TypeScript interactive architecture explorer (bundled into `packages/repolab/viewer-dist`).
- `fixtures/` & `examples/` — Reproducible Git fixture generator and static worked example reports.
