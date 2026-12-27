package manifest

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const ExpectedManifestSchema = "repolab.runtime.manifest.v2"

// RunManifest describes a trusted local v2 runtime supervision run.
type RunManifest struct {
	SchemaVersion      string `json:"schemaVersion"`
	FixtureID          string `json:"fixtureId"`
	RepoPath           string `json:"repoPath"`
	CommitID           string `json:"commitId"`
	SourceHash         string `json:"sourceHash,omitempty"`
	TrustedLocalOnly   bool   `json:"trustedLocalOnly"`
	ComposeFile        string `json:"composeFile,omitempty"`
	ToxiproxyAdminURL  string `json:"toxiproxyAdminUrl,omitempty"`
	ToxiproxyProxyName string `json:"toxiproxyProxyName,omitempty"`
	ToxiproxyListen    string `json:"toxiproxyListen,omitempty"`
	ToxiproxyUpstream  string `json:"toxiproxyUpstream,omitempty"`
	FaultLatencyMs     int    `json:"faultLatencyMs"`
	TimeoutSec         int    `json:"timeoutSec"`
}

// ComputeDirectorySourceHash produces a deterministic SHA-256 over fixture source files.
func ComputeDirectorySourceHash(root string) (string, error) {
	info, err := os.Stat(root)
	if err != nil {
		return "", fmt.Errorf("stat repoPath %q: %w", root, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("repoPath %q is not a directory", root)
	}

	var paths []string
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if d.IsDir() && (name == ".git" || name == "node_modules" || name == "target" || name == ".tmp") {
			return filepath.SkipDir
		}
		if !d.IsDir() {
			rel, relErr := filepath.Rel(root, p)
			if relErr != nil {
				return relErr
			}
			paths = append(paths, filepath.ToSlash(rel))
		}
		return nil
	})
	if err != nil {
		return "", err
	}

	sort.Strings(paths)
	h := sha256.New()
	for _, rel := range paths {
		data, readErr := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
		if readErr != nil {
			return "", readErr
		}
		fh := sha256.Sum256(data)
		h.Write([]byte(rel))
		h.Write([]byte{0})
		h.Write([]byte(hex.EncodeToString(fh[:])))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Validate checks manifest schema, local trust constraints, bounds, and source identity.
func (m *RunManifest) Validate() error {
	if m.SchemaVersion != ExpectedManifestSchema {
		return fmt.Errorf("invalid schemaVersion %q: expected %q", m.SchemaVersion, ExpectedManifestSchema)
	}
	if !m.TrustedLocalOnly {
		return errors.New("v2 runtime plugin requires trustedLocalOnly=true; remote untrusted execution is forbidden")
	}
	if strings.TrimSpace(m.FixtureID) == "" {
		return errors.New("manifest missing fixtureId")
	}
	if strings.TrimSpace(m.RepoPath) == "" {
		return errors.New("manifest missing repoPath")
	}
	if strings.TrimSpace(m.CommitID) == "" {
		return errors.New("manifest missing commitId")
	}
	if m.TimeoutSec <= 0 || m.TimeoutSec > 300 {
		return fmt.Errorf("manifest timeoutSec=%d out of allowed bounds [1, 300]", m.TimeoutSec)
	}
	if m.FaultLatencyMs < 0 || m.FaultLatencyMs > 30000 {
		return fmt.Errorf("manifest faultLatencyMs=%d out of bounded limit [0, 30000]", m.FaultLatencyMs)
	}

	computedHash, err := ComputeDirectorySourceHash(m.RepoPath)
	if err != nil {
		return err
	}
	if m.SourceHash != "" && m.SourceHash != computedHash {
		return fmt.Errorf("sourceHash mismatch: manifest=%s actual=%s", m.SourceHash, computedHash)
	}
	if m.SourceHash == "" {
		m.SourceHash = computedHash
	}
	return nil
}

// LoadAndValidate reads a manifest JSON file from disk and validates it.
func LoadAndValidate(path string) (*RunManifest, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read manifest %q: %w", path, err)
	}
	var m RunManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("parse manifest JSON: %w", err)
	}
	if err := m.Validate(); err != nil {
		return nil, err
	}
	return &m, nil
}
