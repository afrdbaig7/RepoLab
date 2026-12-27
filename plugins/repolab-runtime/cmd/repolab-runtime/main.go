package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/repolab/repolab-runtime/internal/manifest"
	"github.com/repolab/repolab-runtime/internal/supervisor"
)

func main() {
	manifestPath := flag.String("manifest", "", "Path to trusted local repolab.runtime.manifest.v2 JSON file")
	repoPath := flag.String("repo", ".", "Path to trusted local fixture directory")
	commitID := flag.String("commit", "HEAD", "Pinned Git commit SHA for runtime evidence")
	fixtureID := flag.String("fixture", "checkout-service", "Fixture identifier")
	scenario := flag.String("scenario", "checkout-latency-fault", "Fault injection scenario name")
	mode := flag.String("mode", "local-fixture", "Execution mode: local-fixture or docker")
	faultMs := flag.Int("fault-latency-ms", 250, "Bounded downstream fault latency (ms)")
	timeoutSec := flag.Int("timeout", 45, "Supervisor timeout in seconds")
	outFile := flag.String("out", "", "Optional output path for runtime report JSON")
	flag.Parse()

	var m *manifest.RunManifest
	var err error
	if *manifestPath != "" {
		m, err = manifest.LoadAndValidate(*manifestPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "manifest error: %v\n", err)
			os.Exit(1)
		}
	} else {
		m = &manifest.RunManifest{
			SchemaVersion:    manifest.ExpectedManifestSchema,
			FixtureID:        *fixtureID,
			RepoPath:         *repoPath,
			CommitID:         *commitID,
			TrustedLocalOnly: true,
			FaultLatencyMs:   *faultMs,
			TimeoutSec:       *timeoutSec,
		}
		if err = m.Validate(); err != nil {
			fmt.Fprintf(os.Stderr, "validation error: %v\n", err)
			os.Exit(1)
		}
	}

	report, err := supervisor.Run(context.Background(), supervisor.ExecuteOptions{
		Manifest: m,
		Mode:     *mode,
		Scenario: *scenario,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "runtime supervision error: %v\n", err)
		os.Exit(1)
	}

	raw, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "marshal error: %v\n", err)
		os.Exit(1)
	}
	if *outFile != "" {
		if writeErr := os.WriteFile(*outFile, append(raw, '\n'), 0o600); writeErr != nil {
			fmt.Fprintf(os.Stderr, "write report failed: %v\n", writeErr)
			os.Exit(1)
		}
	}
	fmt.Println(string(raw))
}
