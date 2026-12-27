package otel

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"
)

// Span represents an OpenTelemetry-shaped trace record collected for v2 runtime outcomes.
type Span struct {
	TraceID    string            `json:"traceId"`
	SpanID     string            `json:"spanId"`
	Name       string            `json:"name"`
	Scenario   string            `json:"scenario"`
	StartMs    int64             `json:"startUnixMs"`
	DurationMs int64             `json:"durationMs"`
	Status     string            `json:"status"`
	Attributes map[string]string `json:"attributes,omitempty"`
}

// Collector receives OTLP-style JSON spans over loopback HTTP and records local supervisor spans.
type Collector struct {
	mu       sync.Mutex
	spans    []Span
	server   *http.Server
	endpoint string
}

// StartCollector binds 127.0.0.1:0 with POST /v1/traces.
func StartCollector() (*Collector, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("otel listen: %w", err)
	}
	c := &Collector{
		endpoint: fmt.Sprintf("http://%s/v1/traces", ln.Addr().String()),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/traces", c.handleIngest)
	c.server = &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		_ = c.server.Serve(ln)
	}()
	return c, nil
}

func (c *Collector) Endpoint() string {
	return c.endpoint
}

func (c *Collector) handleIngest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var payload struct {
		Spans []Span `json:"spans"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&payload); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	c.mu.Lock()
	c.spans = append(c.spans, payload.Spans...)
	c.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"accepted":true}`))
}

func (c *Collector) Record(span Span) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.spans = append(c.spans, span)
}

func (c *Collector) Spans() []Span {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]Span, len(c.spans))
	copy(out, c.spans)
	return out
}

func (c *Collector) Close(ctx context.Context) error {
	if c.server == nil {
		return nil
	}
	return c.server.Shutdown(ctx)
}
