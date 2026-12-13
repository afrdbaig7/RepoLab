# RepoLab Read-Only MCP Setup Guide

RepoLab exposes a **read-only Model Context Protocol (MCP)** server over both remote HTTP (`POST /mcp`) and local stdio (`repolab mcp --repo .`).

- **Public boundary**: Remote `POST /mcp` only serves explicitly published (`visibility: "public"`) maps and public explainer video metadata. Private snapshots are never exposed over unauthenticated MCP.

## 1. Claude Code

**Local stdio** (`.mcp.json` or `claude mcp add`):

```json
{
  "mcpServers": {
    "repolab": {
      "command": "npx",
      "args": ["repolab", "mcp", "--repo", "."]
    }
  }
}
```

**Remote HTTP**:

```bash
claude mcp add --transport http repolab https://<your-repolab-host>/mcp
```

## 2. Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.repolab]
command = "npx"
args = ["repolab", "mcp", "--repo", "."]

# Or remote HTTP:
# [mcp_servers.repolab_remote]
# url = "https://<your-repolab-host>/mcp"
```

## 3. Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "repolab": {
      "command": "npx",
      "args": ["repolab", "mcp", "--repo", "."]
    },
    "repolab-remote": {
      "httpUrl": "https://<your-repolab-host>/mcp"
    }
  }
}
```

## 4. Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "repolab": {
      "command": "npx",
      "args": ["repolab", "mcp", "--repo", "."]
    }
  }
}
```
