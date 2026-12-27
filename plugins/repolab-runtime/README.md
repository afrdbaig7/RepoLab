# RepoLab v2 Runtime Plugin (`plugins/repolab-runtime`)

Optional Go supervisor for explicitly trusted local failure-and-recovery experiments. The static RepoLab CLI and web explorer (`packages/repolab`, `crates/`) remain 100% independently installable with zero Go or Docker prerequisites.

## Architecture

- **`internal/manifest`**: Validates `repolab.runtime.manifest.v2`, requires `trustedLocalOnly: true`, bounds timeouts and fault latencies, and computes deterministic SHA-256 `sourceHash` across fixture files.
- **`internal/ipc`**: Versioned NDJSON loopback protocol (`repolab.ipc.v2`) rejecting mismatched client versions.
- **`internal/otel`**: Local `/v1/traces` HTTP receiver recording real OpenTelemetry spans (`baseline` and `fault_and_recovery`) into the output report.
- **`internal/toxiproxy`**: Toxiproxy Admin HTTP client (`:8474`) injecting bounded downstream latency toxics and tearing them down cleanly.
- **`internal/docker`**: Isolated Docker Compose runner (`internal` bridge network, `no-new-privileges`, `read_only`) with guaranteed `down -v --remove-orphans` cleanup.
- **`fixtures/checkout-service`**: Reproducible HTTP checkout + downstream service demonstrating clean baseline SLO and bounded retry + fallback recovery under fault injection.

## Build, Test & Import Into Flagship Review (`Go >= 1.22`)

```bash
cd plugins/repolab-runtime
go test ./...
go build ./cmd/repolab-runtime
./repolab-runtime --repo ./fixtures/checkout-service --commit HEAD --mode local-fixture --out runtime-report.json

# Import separately into RepoLab static review (distinguished from CI test evidence):
npx repolab review main feature/checkout --runtime-evidence ./plugins/repolab-runtime/runtime-report.json
```
