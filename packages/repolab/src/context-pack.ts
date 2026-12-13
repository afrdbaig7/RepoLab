import type {
  ExcludedFile,
  GraphEdge,
  ModuleNode,
  RepoLabReport,
  SnapshotGraph,
} from './types.js';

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
  const tokenBudget = Math.max(32, selection.tokenBudget ?? 8000);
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
  if (reasonsByFile.size === 0) {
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

  const orderedFiles = Array.from(reasonsByFile.keys()).sort((a, b) => {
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

  const headerReserveTokens = Math.min(
    Math.floor(tokenBudget * 0.35),
    120 + relationships.length * 14,
  );
  let remainingTokens = Math.max(16, tokenBudget - headerReserveTokens);
  let anyTruncated = false;

  const entries: ContextModuleEntry[] = [];
  for (const filePath of orderedFiles) {
    const mod = moduleById.get(filePath)!;
    const rawSource = getSourceText(report, filePath) ?? '';
    const lines = rawSource.split(/\r?\n/);
    const numberedLines = lines.map((line, idx) => `${idx + 1}: ${line}`);
    const fullText = numberedLines.join('\n');
    const fullTokens = estimateTokens(fullText);
    const reasons = Array.from(reasonsByFile.get(filePath) ?? []).sort();

    if (remainingTokens <= 24) {
      anyTruncated = true;
      entries.push({
        path: filePath,
        language: mod.language,
        contentHash: mod.contentHash,
        lineCount: mod.lineCount,
        status: 'omitted',
        includedLines: 0,
        estimatedTokens: 0,
        selectionReasons: reasons,
        excerpt: '',
      });
      continue;
    }

    if (fullTokens <= remainingTokens) {
      remainingTokens -= fullTokens;
      entries.push({
        path: filePath,
        language: mod.language,
        contentHash: mod.contentHash,
        lineCount: mod.lineCount,
        status: 'full',
        includedLines: lines.length,
        estimatedTokens: fullTokens,
        selectionReasons: reasons,
        excerpt: fullText,
      });
      continue;
    }

    // Truncate deterministically at line boundary.
    anyTruncated = true;
    const maxChars = remainingTokens * 4;
    const keptLines: string[] = [];
    let usedChars = 0;
    for (const line of numberedLines) {
      const nextChars = usedChars + line.length + 1;
      if (nextChars > maxChars && keptLines.length > 0) break;
      if (nextChars > maxChars) {
        keptLines.push(line.slice(0, Math.max(1, maxChars)));
        break;
      }
      keptLines.push(line);
      usedChars = nextChars;
    }
    const excerpt = `${keptLines.join('\n')}\n... [truncated at ${keptLines.length}/${lines.length} lines due to token budget]`;
    const excerptTokens = estimateTokens(excerpt);
    remainingTokens = Math.max(0, remainingTokens - excerptTokens);
    entries.push({
      path: filePath,
      language: mod.language,
      contentHash: mod.contentHash,
      lineCount: mod.lineCount,
      status: 'truncated',
      includedLines: keptLines.length,
      estimatedTokens: excerptTokens,
      selectionReasons: reasons,
      excerpt,
    });
  }

  const normalizedFilesSet = new Set((selection.files ?? []).map(normalizePathFilter));
  const excludedMatches = snapshot.excluded.filter((ex) => {
    if (normalizedFilesSet.has(ex.path)) return true;
    return normalizedFolders.some((folder) => ex.path === folder || ex.path.startsWith(`${folder}/`));
  });

  const mdLines: string[] = [];
  mdLines.push(`# RepoLab Context Pack: ${snapshot.meta.repositoryName}`);
  mdLines.push('');
  mdLines.push(`- **Ref**: \`${snapshot.meta.refName}\``);
  mdLines.push(`- **Commit / Identity**: \`${snapshot.meta.commitId}\``);
  if (snapshot.meta.provenance?.contentIdentity) {
    mdLines.push(`- **Content SHA-256**: \`${snapshot.meta.provenance.contentIdentity}\``);
  }
  const usedModuleTokens = entries.reduce((sum, e) => sum + e.estimatedTokens, 0);
  const totalEstimatedTokens = headerReserveTokens + usedModuleTokens;
  mdLines.push(`- **Budget**: ~${totalEstimatedTokens} / ${tokenBudget} estimated tokens${anyTruncated ? ' (truncated)' : ''}`);
  mdLines.push(`- **Snapshot Exclusions**: ${snapshot.excluded.length} total excluded files (${excludedMatches.length} matched selection filters)`);
  mdLines.push('');

  if (excludedMatches.length > 0) {
    mdLines.push('## Excluded Matches');
    for (const ex of excludedMatches) {
      mdLines.push(`- \`${ex.path}\` (${ex.reason}): ${ex.detail ?? ''}`);
    }
    mdLines.push('');
  }

  mdLines.push('## Selected Relationships');
  if (relationships.length === 0) {
    mdLines.push('_No dependency edges connected the selected modules._');
  } else {
    for (const rel of relationships) {
      const lineList = rel.evidenceLines.map((l) => `L${l}`).join(', ');
      mdLines.push(
        `- [${rel.boundary}] \`${rel.from}\` -> \`${rel.to}\` (${rel.kinds.join(', ')}; ${lineList || 'edge'})`,
      );
    }
  }
  mdLines.push('');

  mdLines.push('## Source Excerpts');
  for (const entry of entries) {
    mdLines.push('');
    mdLines.push(
      `### \`${entry.path}\` (${entry.language}, ${entry.status}, lines ${entry.includedLines}/${entry.lineCount})`,
    );
    if (entry.status === 'omitted') {
      mdLines.push('_Omitted due to token budget._');
    } else {
      mdLines.push('```' + entry.language);
      mdLines.push(entry.excerpt);
      mdLines.push('```');
    }
  }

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
    markdown: mdLines.join('\n') + '\n',
    entries,
  };
}
