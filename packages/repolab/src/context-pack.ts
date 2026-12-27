import type { ExcludedFile, GraphEdge, ModuleNode, RepoLabReport, SnapshotGraph } from './types.js';

export interface ContextPackSelection {
  files?: string[];
  folders?: string[];
  symbols?: string[];
  focusFile?: string;
  neighborhoodDepth?: number;
  direction?: 'both' | 'inbound' | 'outbound';
  tokenBudget?: number;
}

export interface ContextModuleEntry {
  path: string;
  language: string;
  contentHash: string;
  lineCount: number;
  status: 'full' | 'truncated' | 'omitted';
  includedLines: number;
  estimatedTokens: number;
  selectionReasons: string[];
  excerpt: string;
}

export interface ContextRelationship {
  from: string;
  to: string;
  kinds: string[];
  isTypeOnly: boolean;
  boundary: 'internal' | 'inbound' | 'outbound';
  evidenceLines: number[];
}

export interface ContextPackManifest {
  schemaVersion: 'repolab.context.v1';
  repositoryName: string;
  refName: string;
  commitId: string;
  contentIdentity?: string | null;
  analyzerVersion: string;
  tokenBudget: number;
  estimatedTokens: number;
  truncated: boolean;
  selectedFiles: string[];
  omittedFiles: string[];
  excludedMatches: ExcludedFile[];
  totalExcludedInSnapshot: number;
  modules: Array<Omit<ContextModuleEntry, 'excerpt'>>;
  relationships: ContextRelationship[];
}

export interface ContextPackResult {
  manifest: ContextPackManifest;
  markdown: string;
  entries: ContextModuleEntry[];
}

export function getReportSnapshot(report: RepoLabReport): SnapshotGraph {
  return report.mode === 'open' ? report.snapshot : report.head;
}

export function getSourceText(report: RepoLabReport, filePath: string): string | undefined {
  const snapshot = getReportSnapshot(report);
  const byCommit = report.sources[`${snapshot.meta.commitId}:${filePath}`];
  if (typeof byCommit === 'string') return byCommit;
  const direct = report.sources[filePath];
  return typeof direct === 'string' ? direct : undefined;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function normalizePathFilter(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function collectNeighborhood(
  snapshot: SnapshotGraph,
  startFile: string,
  depth: number,
  direction: 'both' | 'inbound' | 'outbound',
): Map<string, number> {
  const distances = new Map<string, number>();
  const moduleIds = new Set(snapshot.modules.map((m) => m.id));
  if (!moduleIds.has(startFile)) return distances;

  distances.set(startFile, 0);
  const queue: Array<{ id: string; dist: number }> = [{ id: startFile, dist: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist >= depth) continue;
    for (const edge of snapshot.edges) {
      const nextIds: string[] = [];
      if ((direction === 'both' || direction === 'outbound') && edge.from === cur.id) {
        nextIds.push(edge.to);
      }
      if ((direction === 'both' || direction === 'inbound') && edge.to === cur.id) {
        nextIds.push(edge.from);
      }
      for (const nextId of nextIds) {
        if (!moduleIds.has(nextId) || distances.has(nextId)) continue;
        distances.set(nextId, cur.dist + 1);
        queue.push({ id: nextId, dist: cur.dist + 1 });
      }
    }
  }
  return distances;
}

export function buildContextPack(
  report: RepoLabReport,
  selection: ContextPackSelection = {},
): ContextPackResult {
  const snapshot = getReportSnapshot(report);
  const tokenBudget = Math.max(32, Math.floor(Number(selection.tokenBudget) || 8000));
  const depth = Math.max(0, Math.min(4, selection.neighborhoodDepth ?? 1));
  const direction = selection.direction ?? 'both';

  const moduleById = new Map<string, ModuleNode>(snapshot.modules.map((m) => [m.id, m]));
  const reasonsByFile = new Map<string, Set<string>>();
  const addReason = (file: string, reason: string) => {
    if (!moduleById.has(file)) return;
    let set = reasonsByFile.get(file);
    if (!set) {
      set = new Set();
      reasonsByFile.set(file, set);
    }
    set.add(reason);
  };

  for (const rawFile of selection.files ?? []) {
    const clean = normalizePathFilter(rawFile);
    if (moduleById.has(clean)) {
      addReason(clean, 'file');
    }
  }

  const normalizedFolders = (selection.folders ?? []).map(normalizePathFilter).filter(Boolean);
  for (const mod of snapshot.modules) {
    for (const folder of normalizedFolders) {
      if (mod.id === folder || mod.id.startsWith(`${folder}/`)) {
        addReason(mod.id, `folder:${folder}`);
      }
    }
  }

  const symbolTargets = new Set((selection.symbols ?? []).map((s) => s.trim()).filter(Boolean));
  if (symbolTargets.size > 0) {
    for (const mod of snapshot.modules) {
      for (const exp of mod.exports) {
        if (symbolTargets.has(exp.name)) {
          addReason(mod.id, `symbol:${exp.name}`);
        }
      }
    }
  }

  if (selection.focusFile) {
    const focus = normalizePathFilter(selection.focusFile);
    const distances = collectNeighborhood(snapshot, focus, depth, direction);
    for (const [id, dist] of distances.entries()) {
      addReason(id, dist === 0 ? 'focus' : `neighbor:hop-${dist}`);
    }
  }

  // Deterministic default selection if user requested an overview context pack without explicit filters.
  const explicit =
    selection.files?.length || normalizedFolders.length || symbolTargets.size || selection.focusFile;
  if (!explicit) {
    const ranked = [...snapshot.modules].sort((a, b) => {
      const fwA = a.frameworks?.length ? 1 : 0;
      const fwB = b.frameworks?.length ? 1 : 0;
      if (fwA !== fwB) return fwB - fwA;
      const degA = a.inDegree + a.outDegree;
      const degB = b.inDegree + b.outDegree;
      if (degA !== degB) return degB - degA;
      return a.id.localeCompare(b.id);
    });
    for (const mod of ranked) {
      addReason(mod.id, 'default-ranked');
    }
  }

  const orderedFiles = Array.from(reasonsByFile.keys());
  if (explicit)
    orderedFiles.sort((a, b) => {
      const focus = selection.focusFile ? normalizePathFilter(selection.focusFile) : '';
      if (a === focus) return -1;
      if (b === focus) return 1;
      const isFileA = reasonsByFile.get(a)?.has('file') ? 0 : 1;
      const isFileB = reasonsByFile.get(b)?.has('file') ? 0 : 1;
      if (isFileA !== isFileB) return isFileA - isFileB;
      return a.localeCompare(b);
    });

  const selectedSet = new Set(orderedFiles);
  const relationships: ContextRelationship[] = snapshot.edges
    .filter((e: GraphEdge) => selectedSet.has(e.from) || selectedSet.has(e.to))
    .map((e) => {
      const fromIn = selectedSet.has(e.from);
      const toIn = selectedSet.has(e.to);
      const boundary: ContextRelationship['boundary'] =
        fromIn && toIn ? 'internal' : fromIn ? 'outbound' : 'inbound';
      return {
        from: e.from,
        to: e.to,
        kinds: e.kinds,
        isTypeOnly: e.isTypeOnly,
        boundary,
        evidenceLines: e.evidence.map((ev) => ev.span.startLine),
      };
    })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  const normalizedFilesSet = new Set((selection.files ?? []).map(normalizePathFilter));
  const excludedMatches = snapshot.excluded.filter((ex) => {
    if (normalizedFilesSet.has(ex.path)) return true;
    return normalizedFolders.some((folder) => ex.path === folder || ex.path.startsWith(folder + '/'));
  });

  // Budget the entire Markdown including headings, relationships and fences.
  // Keep the full relationship and exclusion inventories in the JSON manifest.
  const limit = tokenBudget * 4;
  let markdown = '';
  let anyTruncated = false;
  function append(text: string, ceiling = limit) {
    if (markdown.length + text.length > ceiling) {
      anyTruncated = true;
      return false;
    }
    markdown += text;
    return true;
  }

  const metaLimit = Math.floor(limit * 0.4);
  append(`# RepoLab Context Pack: ${snapshot.meta.repositoryName}\n\n`, metaLimit);
  append(`- Ref: ${snapshot.meta.refName}\n- Commit / Identity: ${snapshot.meta.commitId}\n`, metaLimit);
  if (snapshot.meta.provenance?.contentIdentity) {
    append(`- Content SHA-256: ${snapshot.meta.provenance.contentIdentity}\n`, metaLimit);
  }
  append(
    `- Snapshot exclusions: ${snapshot.excluded.length} total, ${excludedMatches.length} matched\n`,
    metaLimit,
  );
  for (const ex of excludedMatches) {
    if (!append(`- \`${ex.path}\` (${ex.reason})\n`, metaLimit / 2)) break;
  }
  if (relationships.length && append('\n## Selected Relationships\n', metaLimit)) {
    for (const rel of relationships) {
      const lines = rel.evidenceLines.map((n) => 'L' + n).join(', ');
      if (
        !append(
          `- [${rel.boundary}] \`${rel.from}\` -> \`${rel.to}\` (${rel.kinds.join(', ')}; ${lines})\n`,
          metaLimit,
        )
      )
        break;
    }
  }
  append('\n## Source Excerpts\n');
  const entries: ContextModuleEntry[] = [];
  for (const filePath of orderedFiles) {
    const mod = moduleById.get(filePath)!;
    const entry: ContextModuleEntry = {
      path: filePath,
      language: mod.language,
      contentHash: mod.contentHash,
      lineCount: mod.lineCount,
      selectionReasons: [...reasonsByFile.get(filePath)!].sort(),
      status: 'omitted',
      includedLines: 0,
      estimatedTokens: 0,
      excerpt: '',
    };
    entries.push(entry);
    const heading = '\n### `' + filePath + '`\n```' + mod.language + '\n';
    const footer = '\n```\n';
    const available = limit - markdown.length - heading.length - footer.length;
    if (available < 12) {
      anyTruncated = true;
      continue;
    }
    const source = getSourceText(report, filePath) ?? '';
    const lines = source.split(/\r?\n/);
    entry.status = 'full';
    for (const [i, line] of lines.entries()) {
      const next = (i ? '\n' : '') + (i + 1) + ': ' + line;
      if (entry.excerpt.length + next.length > available) {
        entry.status = 'truncated';
        anyTruncated = true;
        if (!i) {
          entry.excerpt = next.slice(0, available - 1) + '…';
          entry.includedLines = 1;
        }
        break;
      }
      entry.excerpt += next;
      entry.includedLines++;
    }
    entry.estimatedTokens = estimateTokens(entry.excerpt);
    append(heading + entry.excerpt + footer);
  }
  if (anyTruncated) append('\n[Truncated to token budget]\n');
  const totalEstimatedTokens = estimateTokens(markdown);

  const manifest: ContextPackManifest = {
    schemaVersion: 'repolab.context.v1',
    repositoryName: snapshot.meta.repositoryName,
    refName: snapshot.meta.refName,
    commitId: snapshot.meta.commitId,
    contentIdentity: snapshot.meta.provenance?.contentIdentity ?? null,
    analyzerVersion: snapshot.meta.analyzerVersion,
    tokenBudget,
    estimatedTokens: totalEstimatedTokens,
    truncated: anyTruncated,
    selectedFiles: entries.filter((e) => e.status !== 'omitted').map((e) => e.path),
    omittedFiles: entries.filter((e) => e.status === 'omitted').map((e) => e.path),
    excludedMatches,
    totalExcludedInSnapshot: snapshot.excluded.length,
    modules: entries.map(({ excerpt: _excerpt, ...meta }) => meta),
    relationships,
  };

  return {
    manifest,
    markdown,
    entries,
  };
}
