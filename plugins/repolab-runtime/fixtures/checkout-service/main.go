package main

import (
	"fmt"
	"net/http"
	"os"
	"time"
)

func main() {
	downstream := os.Getenv("DOWNSTREAM_URL")
	if downstream == "" {
		downstream = "http://127.0.0.1:8666/authorize"
	}
	client := &http.Client{Timeout: 200 * time.Millisecond}

	http.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	})
	http.HandleFunc("/authorize", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"authorized":true}`))
	})
	http.HandleFunc("/checkout", func(w http.ResponseWriter, _ *http.Request) {
		for attempt := 1; attempt <= 2; attempt++ {
			res, err := client.Get(downstream)
			if err == nil {
				res.Body.Close()
				if res.StatusCode == http.StatusOK {
					w.Header().Set("Content-Type", "application/json")
					_, _ = fmt.Fprintf(w, `{"status":"ok","attempt":%d}`, attempt)
					return
				}
			}
		}
		// Bounded recovery fallback when downstream fails/slows
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"degraded_recovered","fallback":true}`))
	})

	addr := ":8080"
	if p := os.Getenv("PORT"); p != "" {
		addr = ":" + p
	}
	if err := http.ListenAndServe(addr, nil); err != nil {
		os.Exit(1)
	}
}
