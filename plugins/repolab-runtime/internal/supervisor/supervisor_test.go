package supervisor_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/repolab/repolab-runtime/internal/ipc"
	"github.com/repolab/repolab-runtime/internal/manifest"
	"github.com/repolab/repolab-runtime/internal/supervisor"
)

func TestManifestValidationRejectsUntrustedOrMismatchedHash(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "app.ts"), []byte("export const a = 1;\n"), 0o600)

	untrusted := &manifest.RunManifest{
		SchemaVersion:    manifest.ExpectedManifestSchema,
		FixtureID:        "checkout-fix",
		RepoPath:         dir,
		CommitID:         "abc1234",
		TrustedLocalOnly: false,
		TimeoutSec:       30,
	}
	if err := untrusted.Validate(); err == nil {
		t.Fatal("expected error when trustedLocalOnly=false")
	}

	badHash := &manifest.RunManifest{
		SchemaVersion:    manifest.ExpectedManifestSchema,
		FixtureID:        "checkout-fix",
		RepoPath:         dir,
		CommitID:         "abc1234",
		SourceHash:       "deadbeef",
		TrustedLocalOnly: true,
		TimeoutSec:       30,
	}
	if err := badHash.Validate(); err == nil {
		t.Fatal("expected sourceHash mismatch failure")
	}
}

func TestVersionedIPCRejectsMismatchedProtocol(t *testing.T) {
	srv, err := ipc.StartLoopback()
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	_, err = ipc.SendEnvelope(srv.Addr(), ipc.Envelope{
		Version: "repolab.ipc.v1",
		Type:    "baseline_complete",
		RunID:   "r1",
	})
	if err == nil {
		t.Fatal("expected version mismatch error for v1 envelope")
	}

	ack, err := ipc.SendEnvelope(srv.Addr(), ipc.Envelope{
		Version: ipc.ProtocolVersion,
		Type:    "baseline_complete",
		RunID:   "r2",
	})
	if err != nil {
		t.Fatalf("expected valid v2 IPC envelope, got %v", err)
	}
	if ack.Type != "ack" {
		t.Fatalf("expected ack, got %s", ack.Type)
	}
}

func TestSupervisorReproducesFailureRecoveryWithMockToxiproxyAndOtel(t *testing.T) {
	var addedToxic bool
	var removedToxic bool
	toxiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/proxies/checkout_downstream/toxics":
			addedToxic = true
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"name":"bounded_latency"}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/proxies/checkout_downstream/toxics/bounded_latency":
			removedToxic = true
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer toxiSrv.Close()

	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "main.go"), []byte("package main\n"), 0o600)

	m := &manifest.RunManifest{
		SchemaVersion:      manifest.ExpectedManifestSchema,
		FixtureID:          "checkout-service",
		RepoPath:           dir,
		CommitID:           "rev-head-123",
		TrustedLocalOnly:   true,
		ToxiproxyAdminURL:  toxiSrv.URL,
		ToxiproxyProxyName: "checkout_downstream",
		FaultLatencyMs:     120,
		TimeoutSec:         30,
	}

	rep, err := supervisor.Run(context.Background(), supervisor.ExecuteOptions{
		Manifest: m,
		Mode:     "local-fixture",
		Scenario: "checkout-latency-fault",
	})
	if err != nil {
		t.Fatalf("supervisor Run failed: %v", err)
	}

	if rep.Baseline.Status != "passed" {
		t.Fatalf("expected baseline passed, got %s", rep.Baseline.Status)
	}
	if !rep.FaultOutcome.Recovered || !rep.FaultOutcome.FallbackActivated || rep.FaultOutcome.RetryAttempts != 2 {
		t.Fatalf("unexpected fault outcome: %+v", rep.FaultOutcome)
	}
	if !addedToxic || !removedToxic {
		t.Fatalf("expected toxiproxy toxic add=%v remove=%v", addedToxic, removedToxic)
	}
	if len(rep.OtelSpans) != 2 {
		t.Fatalf("expected 2 OTel spans (baseline + fault_and_recovery), got %d", len(rep.OtelSpans))
	}
	raw, _ := json.Marshal(rep)
	if len(raw) == 0 {
		t.Fatal("expected non-empty JSON report")
	}
}
