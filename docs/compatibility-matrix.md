# RepoLab Compatibility Matrix

Documented compatibility baselines for language parsers, compiler hosts, AI model adapters, SDKs, and optional integrations.

| Component | Tested Version / Range | Status & Notes |
| --- | --- | --- |
| **Rust Engine (`rustc` / `repolab-core`)** | `rustc 1.92.0`, `oxc_parser 0.126.0`, `tree-sitter 0.25.10`, `tree-sitter-python 0.25.0` | Compiled & verified (`win32-x64-msvc`); Linux/macOS targets configured in CI matrix |
| **Node.js & Service Runtime** | Node `24.18.0` (`>=20.0.0`), built-in `node:sqlite`, Fastify `5.12.8`, `yauzl 3.4.0` | Zero external database daemon required |
| **JavaScript / TypeScript Parser & Resolver** | ES modules, CommonJS, JSX, TSX, `.d.ts`, `typescript@5.9.3` | Snapshot-isolated `ts.createCompilerHost`, plugins disabled |
| **Python & Notebooks** | `.py`, `.pyi` (Tree-sitter bounded AST `200k` nodes), `.ipynb` (`<=2 MiB`, `<=500` cells) | Relative & dotted package resolution; magics neutralized as comments |
| **Framework Conventions** | Next.js (App/Pages Router, `'use client'`/`'use server'`), React, Express, FastAPI, Flask, Django | Structural recognition recorded separately from semantic runtime proof |
| **AI Providers (`GV5`, `GD3`)** | OpenAI, Anthropic, Gemini, Groq, OpenAI-compatible Local (`REPOLAB_LOCAL_LLM_URL`) | Wire protocols verified via mock HTTP test doubles; live cloud keys external |
| **Python SDK (`packages/repolab-py`)** | Python `>=3.10` (tested on Anaconda Python), `networkx 3.3` optional | Wraps `repolab analyze-json` CLI; zero repo execution |
| **MCP Clients (`GD5`)** | MCP JSON-RPC `2024-11-05` (`POST /mcp` + stdio `repolab mcp`) | Ready-to-use configs for Claude Code, Codex CLI, Gemini CLI, Cursor |
| **Explainer Videos (`GD6`)** | FFmpeg `>=6.0` (external binary), WebVTT + SRT captions, Resvg PNG frames | Storyboard/captions/frames verified; host `ffmpeg` & TTS keys optional prerequisites |
| **Upgrade Check (`v1.0`)** | Isolated `typescript@5.9.3` compiler hosts, npm `package-lock.json` / `package.json`, `zod` `3.24.2 -> 4.0.0` | Static type surface check only; runtime semantics require separate tests |
| **Optional v2 Runtime Plugin** | Go `>=1.22` (`plugins/repolab-runtime`), Docker + OpenTelemetry + Toxiproxy contract | Standalone optional plugin; core static CLI requires no Go or Docker |
