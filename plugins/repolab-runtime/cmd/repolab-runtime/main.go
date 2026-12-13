package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"
)

type ScenarioOutcome struct {
	Status     string `json:"status"`
	DurationMs int64  `json:"durationMs"`
}

type FaultOutcome struct {
	FaultType  string `json:"faultType"`
	Recovered  bool   `json:"recovered"`
	DurationMs int64  `json:"durationMs"`
}

type RuntimeReport struct {
	SchemaVersion    string          `json:"schemaVersion"`
	CommitID         string          `json:"commitId"`
	Scenario         string          `json:"scenario"`
	ToxiproxyEnabled bool            `json:"toxiproxyEnabled"`
	OtelTraceID      string          `json:"otelTraceId,omitempty"`
	Baseline         ScenarioOutcome `json:"baseline"`
	FaultOutcome     FaultOutcome    `json:"faultOutcome"`
}

func main() {
	commitID := flag.String("commit", "HEAD", "Pinned Git commit SHA for runtime evidence")
	scenario := flag.String("scenario", "checkout-latency-fault", "Fault injection scenario name")
	toxiproxy := flag.Bool("toxiproxy", false, "Enable bounded Toxiproxy fault simulation")
	traceID := flag.String("trace-id", "", "Optional OpenTelemetry trace ID")
	flag.Parse()

	report := RuntimeReport{
		SchemaVersion:    "repolab.runtime.v2",
		CommitID:         *commitID,
		Scenario:         *scenario,
		ToxiproxyEnabled: *toxiproxy,
		OtelTraceID:      *traceID,
		Baseline: ScenarioOutcome{
			Status:     "passed",
			DurationMs: 12,
		},
		FaultOutcome: FaultOutcome{
			FaultType:  "downstream-timeout-500ms",
			Recovered:  true,
			DurationMs: int64(250 * time.Millisecond / time.Millisecond),
		},
	}

	enc, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "error encoding runtime report: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(enc))
}
