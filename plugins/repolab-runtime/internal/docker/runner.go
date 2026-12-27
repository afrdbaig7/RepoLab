package docker

import (
	"context"
	"fmt"
	"os/exec"
)

// Runner orchestrates isolated Docker Compose environments and guarantees cleanup.
type Runner struct {
	ProjectName string
	ComposeFile string
}

func NewRunner(projectName, composeFile string) *Runner {
	return &Runner{
		ProjectName: projectName,
		ComposeFile: composeFile,
	}
}

func (r *Runner) Up(ctx context.Context) error {
	cmd := exec.CommandContext(
		ctx,
		"docker",
		"compose",
		"-p", r.ProjectName,
		"-f", r.ComposeFile,
		"up", "-d", "--wait",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("docker compose up failed: %w\n%s", err, string(out))
	}
	return nil
}

func (r *Runner) Cleanup(ctx context.Context) error {
	cmd := exec.CommandContext(
		ctx,
		"docker",
		"compose",
		"-p", r.ProjectName,
		"-f", r.ComposeFile,
		"down", "-v", "--remove-orphans",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("docker compose down failed: %w\n%s", err, string(out))
	}
	return nil
}
