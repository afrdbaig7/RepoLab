# RepoLab v2 Runtime Plugin (Optional Supervisor)

Standalone Go supervisor scaffold (`plugins/repolab-runtime`) for explicitly trusted local Docker/Toxiproxy failure-recovery experiments and OpenTelemetry runtime trace correlation (`schemaVersion: "repolab.runtime.v2"`).

The core static RepoLab CLI and analyzer (`packages/repolab` + `crates/`) remain 100% independently installable with zero Go or Docker prerequisites.

## Build (Requires Go >= 1.22)

```bash
cd plugins/repolab-runtime
go build ./cmd/repolab-runtime
./repolab-runtime --commit HEAD --scenario checkout-latency-fault --toxiproxy
```
