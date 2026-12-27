package toxiproxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// Client manages proxies and bounded toxics against the Toxiproxy admin HTTP API.
type Client struct {
	AdminURL string
	HTTP     *http.Client
}

type ProxyConfig struct {
	Name     string `json:"name"`
	Listen   string `json:"listen"`
	Upstream string `json:"upstream"`
	Enabled  bool   `json:"enabled"`
}

type ToxicConfig struct {
	Name       string         `json:"name"`
	Type       string         `json:"type"`
	Stream     string         `json:"stream"`
	Toxicity   float64        `json:"toxicity"`
	Attributes map[string]any `json:"attributes"`
}

func NewClient(adminURL string) *Client {
	return &Client{
		AdminURL: adminURL,
		HTTP:     &http.Client{Timeout: 5 * time.Second},
	}
}

func (c *Client) CreateProxy(ctx context.Context, cfg ProxyConfig) error {
	return c.doJSON(ctx, http.MethodPost, c.AdminURL+"/proxies", cfg, http.StatusCreated)
}

func (c *Client) AddLatencyToxic(ctx context.Context, proxyName, toxicName string, latencyMs int, jitterMs int) error {
	toxic := ToxicConfig{
		Name:     toxicName,
		Type:     "latency",
		Stream:   "downstream",
		Toxicity: 1.0,
		Attributes: map[string]any{
			"latency": latencyMs,
			"jitter":  jitterMs,
		},
	}
	url := fmt.Sprintf("%s/proxies/%s/toxics", c.AdminURL, proxyName)
	return c.doJSON(ctx, http.MethodPost, url, toxic, http.StatusOK)
}

func (c *Client) RemoveToxic(ctx context.Context, proxyName, toxicName string) error {
	url := fmt.Sprintf("%s/proxies/%s/toxics/%s", c.AdminURL, proxyName, toxicName)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 && res.StatusCode != http.StatusNotFound {
		return fmt.Errorf("delete toxic failed: HTTP %d", res.StatusCode)
	}
	return nil
}

func (c *Client) DeleteProxy(ctx context.Context, proxyName string) error {
	url := fmt.Sprintf("%s/proxies/%s", c.AdminURL, proxyName)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 && res.StatusCode != http.StatusNotFound {
		return fmt.Errorf("delete proxy failed: HTTP %d", res.StatusCode)
	}
	return nil
}

func (c *Client) doJSON(ctx context.Context, method, url string, body any, expectedStatus int) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != expectedStatus && res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return fmt.Errorf("%s %s returned HTTP %d", method, url, res.StatusCode)
	}
	return nil
}
