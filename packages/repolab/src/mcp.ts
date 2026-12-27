import { createInterface } from 'node:readline';
import type { DatabaseSync } from 'node:sqlite';
import { analyzeOpen } from './analyze.js';
import { buildDeterministicDiagram, type AiDiagramResult } from './ai-features.js';
import { getReportSnapshot } from './context-pack.js';
import { RepoLabToolkit } from './graph-toolkit.js';
import type { OpenReport } from './types.js';

export interface McpVideoMetadata {
  id: string;
  owner: string | null;
  repo: string | null;
  commitId: string;
  durationSec: number;
  hasLandscape: boolean;
  hasVertical: boolean;
  captionsUrl: string;
  landscapeUrl?: string;
  verticalUrl?: string;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const READ_ONLY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'search_published_maps',
    description: 'Search explicitly published public repository architecture maps (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional owner/repo substring filter.' },
        limit: { type: 'number', description: 'Max maps to return (default 20).' },
      },
    },
  },
  {
    name: 'get_architecture_map',
    description:
      'Retrieve architecture explanation, components, connections, Mermaid flowchart, Markdown, and public video metadata for a published public snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        snapshotId: { type: 'string' },
      },
    },
  },
  {
    name: 'get_dependency_paths',
    description: 'Query shortest dependency paths between two files in a published or local snapshot.',
    inputSchema: {
      type: 'object',
      required: ['fromFile', 'toFile'],
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        snapshotId: { type: 'string' },
        fromFile: { type: 'string' },
        toFile: { type: 'string' },
      },
    },
  },
  {
    name: 'list_published_videos',
    description: 'List published explainer videos (16:9 and 9:16 MP4 + captions) for public snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
      },
    },
  },
];

export function renderArchitectureMarkdown(
  report: OpenReport,
  videos: McpVideoMetadata[] = [],
  diagram = buildDeterministicDiagram(report),
): string {
  const snapshot = getReportSnapshot(report);
  const lines: string[] = [
    `# ${snapshot.meta.repositoryName} — Architecture Map`,
    '',
    `- **Ref**: \`${snapshot.meta.refName}\``,
    `- **Commit / Identity**: \`${snapshot.meta.commitId}\``,
    `- **Completeness**: \`${snapshot.meta.completeness}\``,
    `- **Modules**: ${snapshot.stats.moduleCount} | **Edges**: ${snapshot.stats.edgeCount} | **Cycles**: ${snapshot.stats.cycleGroupCount}`,
    '',
    '## Summary',
    '',
    diagram.explanation,
    '',
    '## Mermaid Diagram',
    '',
    '```mermaid',
    diagram.mermaid.trimEnd(),
    '```',
    '',
    '## Components',
  ];

  for (const comp of diagram.components) {
    const fileLinks = comp.files.map((f) => `\`${f}\``).join(', ');
    lines.push(`- **${comp.label}** (\`${comp.id}\`): ${comp.description} — files: ${fileLinks}`);
  }

  lines.push('', '## Connections');
  if (diagram.connections.length === 0) {
    lines.push('_No inter-component edges detected._');
  } else {
    for (const c of diagram.connections) {
      lines.push(`- \`${c.from}\` -> \`${c.to}\` (${c.label})`);
    }
  }

  if (videos.length > 0) {
    lines.push('', '## Published Explainer Videos');
    for (const v of videos) {
      lines.push(
        `- Video \`${v.id}\` (${v.durationSec}s) — Captions: ${v.captionsUrl}${
          v.landscapeUrl ? ` | Landscape: ${v.landscapeUrl}` : ''
        }${v.verticalUrl ? ` | Vertical: ${v.verticalUrl}` : ''}`,
      );
    }
  }

  return lines.join('\n') + '\n';
}

export interface McpContextProvider {
  listPublishedMaps: (query?: string, limit?: number) => Array<{
    id: string;
    owner: string | null;
    repo: string | null;
    refName: string;
    commitId: string;
    createdAt: string;
  }>;
  getPublishedSnapshot: (opts: {
    owner?: string;
    repo?: string;
    snapshotId?: string;
  }) => { id: string; visibility: 'public' | 'private'; report: OpenReport } | null;
  getSavedDiagram?: (id: string) => AiDiagramResult | undefined;
  listPublishedVideos: (owner?: string, repo?: string, snapshotId?: string) => McpVideoMetadata[];
  localFallbackReport?: OpenReport | null;
}

export function createSqliteMcpProvider(
  db: DatabaseSync,
  localFallbackReport?: OpenReport | null,
): McpContextProvider {
  return {
    localFallbackReport,
    getSavedDiagram: id => {
      const row = db.prepare(`SELECT diagram_json FROM generated_diagrams JOIN snapshots ON snapshots.id = snapshot_id
        WHERE visibility='public' AND snapshot_id = ?`).get(id) as { diagram_json: string } | undefined;
      return row && JSON.parse(row.diagram_json);
    },
    listPublishedMaps: (query = '', limit = 20) => {
      const rows = db
        .prepare(
          "SELECT id, owner, repo, ref_name, commit_id, created_at FROM snapshots WHERE visibility = 'public' ORDER BY created_at DESC LIMIT ?",
        )
        .all(Math.max(1, Math.min(100, limit))) as Array<{
        id: string;
        owner: string | null;
        repo: string | null;
        ref_name: string;
        commit_id: string;
        created_at: string;
      }>;
      const q = query.trim().toLowerCase();
      return rows
        .filter((r) => !q || `${r.owner ?? ''}/${r.repo ?? ''}`.toLowerCase().includes(q))
        .map((r) => ({
          id: r.id,
          owner: r.owner,
          repo: r.repo,
          refName: r.ref_name,
          commitId: r.commit_id,
          createdAt: r.created_at,
        }));
    },
    getPublishedSnapshot: ({ owner, repo, snapshotId }) => {
      if (snapshotId) {
        const row = db
          .prepare('SELECT id, visibility, report_json FROM snapshots WHERE id = ?')
          .get(snapshotId) as
          | { id: string; visibility: 'public' | 'private'; report_json: string }
          | undefined;
        if (!row) return null;
        return {
          id: row.id,
          visibility: row.visibility,
          report: JSON.parse(row.report_json) as OpenReport,
        };
      }
      if (owner && repo) {
        const row = db
          .prepare(
            "SELECT id, visibility, report_json FROM snapshots WHERE visibility = 'public' AND owner = ? AND repo = ? ORDER BY created_at DESC LIMIT 1",
          )
          .get(owner, repo) as
          | { id: string; visibility: 'public' | 'private'; report_json: string }
          | undefined;
        if (!row) return null;
        return {
          id: row.id,
          visibility: row.visibility,
          report: JSON.parse(row.report_json) as OpenReport,
        };
      }
      if (localFallbackReport) {
        return { id: 'local', visibility: 'public', report: localFallbackReport };
      }
      return null;
    },
    listPublishedVideos: (owner, repo, snapshotId) => {
      try {
        const rows = db
          .prepare(
            "SELECT id, snapshot_id, owner, repo, commit_id, duration_sec, landscape_path, vertical_path FROM videos WHERE visibility = 'public' ORDER BY created_at DESC",
          )
          .all() as Array<{
          id: string;
          snapshot_id: string;
          owner: string | null;
          repo: string | null;
          commit_id: string;
          duration_sec: number;
          landscape_path: string | null;
          vertical_path: string | null;
        }>;
        return rows
          .filter(
            (v) =>
              (!owner || v.owner === owner) &&
              (!repo || v.repo === repo) &&
              (!snapshotId || v.snapshot_id === snapshotId),
          )
          .map((v) => ({
            id: v.id,
            owner: v.owner,
            repo: v.repo,
            commitId: v.commit_id,
            durationSec: v.duration_sec,
            hasLandscape: Boolean(v.landscape_path),
            hasVertical: Boolean(v.vertical_path),
            captionsUrl: `/api/videos/${v.id}/download/captions_vtt`,
            landscapeUrl: v.landscape_path ? `/api/videos/${v.id}/download/landscape` : undefined,
            verticalUrl: v.vertical_path ? `/api/videos/${v.id}/download/vertical` : undefined,
          }));
      } catch {
        return [];
      }
    },
  };
}

export function handleMcpJsonRpc(
  req: JsonRpcRequest,
  provider: McpContextProvider,
): JsonRpcResponse | null {
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'repolab-read-only-mcp', version: '0.1.0' },
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: READ_ONLY_MCP_TOOLS },
    };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const name = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    if (name === 'search_published_maps') {
      const maps = provider.listPublishedMaps(
        typeof args.query === 'string' ? args.query : '',
        typeof args.limit === 'number' ? args.limit : 20,
      );
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ maps }, null, 2) }],
        },
      };
    }

    if (name === 'get_architecture_map') {
      const found = provider.getPublishedSnapshot({
        owner: typeof args.owner === 'string' ? args.owner : undefined,
        repo: typeof args.repo === 'string' ? args.repo : undefined,
        snapshotId: typeof args.snapshotId === 'string' ? args.snapshotId : undefined,
      });
      if (!found || found.visibility !== 'public') {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32004,
            message: 'Published public map not found (private snapshots are never exposed over MCP).',
          },
        };
      }
      const diagram = provider.getSavedDiagram?.(found.id) ?? buildDeterministicDiagram(found.report);
      const videos = provider.listPublishedVideos(undefined, undefined, found.id);
      const markdown = renderArchitectureMarkdown(found.report, videos, diagram);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  commitId: diagram.commitId,
                  explanation: diagram.explanation,
                  components: diagram.components,
                  connections: diagram.connections,
                  mermaid: diagram.mermaid,
                  videos,
                  markdown,
                },
                null,
                2,
              ),
            },
          ],
        },
      };
    }

    if (name === 'get_dependency_paths') {
      const found = provider.getPublishedSnapshot({
        owner: typeof args.owner === 'string' ? args.owner : undefined,
        repo: typeof args.repo === 'string' ? args.repo : undefined,
        snapshotId: typeof args.snapshotId === 'string' ? args.snapshotId : undefined,
      });
      if (!found || found.visibility !== 'public') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32004, message: 'Published public or local snapshot not found.' },
        };
      }
      const toolkit = new RepoLabToolkit(found.report);
      const paths = toolkit.findPaths(
        String(args.fromFile ?? ''),
        String(args.toFile ?? ''),
      );
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ paths }, null, 2) }],
        },
      };
    }

    if (name === 'list_published_videos') {
      const videos = provider.listPublishedVideos(
        typeof args.owner === 'string' ? args.owner : undefined,
        typeof args.repo === 'string' ? args.repo : undefined,
      );
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ videos }, null, 2) }],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown or non-read-only MCP tool '${name}'.` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unsupported MCP method '${req.method}'.` },
  };
}

export async function runStdioMcpServer(options: {
  localRepoPath?: string;
  refName?: string;
  db?: DatabaseSync;
}): Promise<void> {
  const localReport = options.localRepoPath
    ? analyzeOpen({ repoPath: options.localRepoPath, refName: options.refName ?? 'HEAD' })
    : null;

  const provider: McpContextProvider = options.db
    ? createSqliteMcpProvider(options.db, localReport)
    : {
        localFallbackReport: localReport,
        listPublishedMaps: () =>
          localReport
            ? [
                {
                  id: 'local',
                  owner: 'local',
                  repo: localReport.snapshot.meta.repositoryName,
                  refName: localReport.snapshot.meta.refName,
                  commitId: localReport.snapshot.meta.commitId,
                  createdAt: new Date().toISOString(),
                },
              ]
            : [],
        getPublishedSnapshot: () =>
          localReport ? { id: 'local', visibility: 'public', report: localReport } : null,
        listPublishedVideos: () => [],
      };

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = handleMcpJsonRpc(msg, provider);
      if (resp) {
        process.stdout.write(JSON.stringify(resp) + '\n');
      }
    } catch (err) {
      const errResp: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Invalid JSON-RPC message: ${(err as Error).message}` },
      };
      process.stdout.write(JSON.stringify(errResp) + '\n');
    }
  }
}
