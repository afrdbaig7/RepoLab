# Self-Hosting RepoLab

RepoLab runs cleanly on a single trusted host using Node.js (`>=20`, tested on Node `24.x`), built-in `node:sqlite`, local disk cache/exports, and the prebuilt `repolab-node` native Rust module.

## 1. Starting the Service

```bash
npm install
npm run build
npx repolab serve --host 127.0.0.1 --port 4310 --db ./data/repolab.sqlite
```

To allow local directory ingestion via `POST /api/analyze/local`, explicitly pass `--allow-local` only in single-user or trusted loopback environments.

## 2. Optional Environment Configuration

| Variable | Purpose | Default Behavior |
| --- | --- | --- |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY` | Enables external model calls (`ai-diagram`, `chat`, model-enhanced `docs`) | Unset -> deterministic no-key maps & docs still work; model routes return `missing_key` error cleanly |
| `REPOLAB_LOCAL_LLM_URL` | OpenAI-compatible local model endpoint (e.g., `http://127.0.0.1:11434/v1`) | `http://127.0.0.1:11434/v1` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Enables optional GitHub OAuth / App login (`/api/auth/github/*`) | Unset -> `/api/auth/github/login` returns `501` unconfigured |
| `REPOLAB_TRACE_ENABLED` | Set to `1` to collect maintainer runtime spans (`/api/observability/traces`) | Disabled (`0`) |
| `REPOLAB_TRACE_CAPTURE_SOURCE` | Opt-in to include source attributes in traces (never enabled by default) | Disabled (`0`) |

## 3. Visibility & Privacy Guarantees

- Private repository snapshots (analyzed via GitHub PAT, OAuth session, or private ZIP upload) bind to an `HttpOnly` `repolab_session` cookie / `x-repolab-session` header.
- Plaintext GitHub PATs are scrubbed immediately after zipball intake and are never written to SQLite.
- `POST /api/credentials/clear` revokes session tokens, clears in-memory OAuth access tokens, and deletes session-bound private snapshots.
- Maintainer traces exclude `token`, `secret`, `key`, and `password` attributes unconditionally and omit source code unless both `REPOLAB_TRACE_ENABLED=1` and `REPOLAB_TRACE_CAPTURE_SOURCE=1` are set.
