import {
  buildContextPack,
  type ContextPackResult,
  type ContextPackSelection,
  getReportSnapshot,
  getSourceText,
} from './context-pack.js';
import type {
  CycleGroup,
  ExternalDep,
  GraphEdge,
  ModuleNode,
  RepoLabReport,
  SnapshotGraph,
} from './types.js';

export type ToolkitEvidenceKind =
  | 'static_graph'
  | 'coverage_file'
  | 'heuristic'
  | 'incomplete';

export interface ToolkitFinding {
  category: string;
  file: string;
  line: number;
  symbol?: string;
  evidenceKind: ToolkitEvidenceKind;
  completeness: 'complete' | 'partial' | 'incomplete';
  rationale: string;
  relatedFiles?: string[];
}

export interface CoverageEvidenceRecord {
  coveredFiles: Record<string, number[]>;
  producer?: string;
}

export interface GraphPathResult {
  nodes: string[];
  edges: Array<{ from: string; to: string; kinds: string[]; lines: number[] }>;
}

export interface DataFlowStep {
  file: string;
  symbol: string;
  line: number;
  via: string;
}

export interface DataFlowResult {
  fromFile: string;
  toFile: string;
  symbol?: string;
  completeness: 'complete' | 'incomplete';
  notes: string[];
  paths: DataFlowStep[][];
}

export interface SubgraphPayload {
  name: string;
  modules: ModuleNode[];
  edges: GraphEdge[];
}

export interface GraphStatistics {
  moduleCount: number;
  edgeCount: number;
  unresolvedCount: number;
  dynamicCount: number;
  partialParseCount: number;
  externalPackageCount: number;
  cycleGroupCount: number;
  languageCounts: Record<string, number>;
  frameworkCounts: Record<string, number>;
  avgDegree: number;
  density: number;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsvCell(val: string | number | boolean): string {
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase().trim();
  if (!n) return 1;
  if (h === n) return 100;
  if (h.includes(n)) return 75 - Math.min(20, h.indexOf(n));
  let hi = 0;
  let ni = 0;
  let streak = 0;
  let maxStreak = 0;
  while (hi < h.length && ni < n.length) {
    if (h[hi] === n[ni]) {
      ni++;
      streak++;
      if (streak > maxStreak) maxStreak = streak;
    } else {
      streak = 0;
    }
    hi++;
  }
  if (ni === n.length) {
    return 30 + maxStreak * 4 - Math.min(15, h.length - n.length);
  }
  return 0;
}

export class RepoLabToolkit {
  readonly report: RepoLabReport;
  readonly snapshot: SnapshotGraph;

  constructor(report: RepoLabReport) {
    this.report = report;
    this.snapshot = getReportSnapshot(report);
  }

  /** 1. fuzzy_search */
  fuzzySearch(query: string, limit = 20): Array<{ module: ModuleNode; score: number; matchedSymbols: string[] }> {
    const scored: Array<{ module: ModuleNode; score: number; matchedSymbols: string[] }> = [];
    for (const mod of this.snapshot.modules) {
      let best = fuzzyScore(mod.id, query);
      const matchedSymbols: string[] = [];
      for (const exp of mod.exports) {
        const s = fuzzyScore(exp.name, query);
        if (s > 0) {
          matchedSymbols.push(exp.name);
          if (s > best) best = s;
        }
      }
      if (best > 0) {
        scored.push({ module: mod, score: best, matchedSymbols });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.module.id.localeCompare(b.module.id));
    return scored.slice(0, Math.max(1, limit));
  }

  /** 2. filter_by_category */
  filterByCategory(filter: {
    language?: string;
    group?: string;
    framework?: string;
    partialParse?: boolean;
  }): ModuleNode[] {
    return this.snapshot.modules.filter((m) => {
      if (filter.language && m.language !== filter.language) return false;
      if (filter.group && m.group !== filter.group) return false;
      if (
        filter.framework &&
        !m.frameworks?.some((f) => f.framework.toLowerCase() === filter.framework!.toLowerCase())
      ) {
        return false;
      }
      if (typeof filter.partialParse === 'boolean' && m.partialParse !== filter.partialParse) {
        return false;
      }
      return true;
    });
  }

  /** 3. find_by_relationship */
  findByRelationship(options: {
    kind?: string;
    isTypeOnly?: boolean;
    fromPattern?: string;
    toPattern?: string;
  } = {}): GraphEdge[] {
    return this.snapshot.edges.filter((e) => {
      if (options.kind && !e.kinds.includes(options.kind as GraphEdge['kinds'][number])) return false;
      if (typeof options.isTypeOnly === 'boolean' && e.isTypeOnly !== options.isTypeOnly) return false;
      if (options.fromPattern && !e.from.includes(options.fromPattern)) return false;
      if (options.toPattern && !e.to.includes(options.toPattern)) return false;
      return true;
    });
  }

  /** 4. get_neighbors */
  getNeighbors(
    nodeId: string,
    direction: 'inbound' | 'outbound' | 'both' = 'both',
  ): { inbound: string[]; outbound: string[] } {
    const inbound = new Set<string>();
    const outbound = new Set<string>();
    for (const e of this.snapshot.edges) {
      if ((direction === 'outbound' || direction === 'both') && e.from === nodeId) {
        outbound.add(e.to);
      }
      if ((direction === 'inbound' || direction === 'both') && e.to === nodeId) {
        inbound.add(e.from);
      }
    }
    return {
      inbound: Array.from(inbound).sort(),
      outbound: Array.from(outbound).sort(),
    };
  }

  /** 5. find_paths */
  findPaths(fromId: string, toId: string, maxDepth = 6, maxPaths = 10): GraphPathResult[] {
    const outAdj = new Map<string, GraphEdge[]>();
    for (const e of this.snapshot.edges) {
      const list = outAdj.get(e.from) ?? [];
      list.push(e);
      outAdj.set(e.from, list);
    }

    const results: GraphPathResult[] = [];
    const queue: Array<{
      nodes: string[];
      edges: GraphPathResult['edges'];
      visited: Set<string>;
    }> = [{ nodes: [fromId], edges: [], visited: new Set([fromId]) }];

    while (queue.length > 0 && results.length < maxPaths) {
      const cur = queue.shift()!;
      const tail = cur.nodes[cur.nodes.length - 1];
      if (tail === toId && cur.edges.length > 0) {
        results.push({ nodes: cur.nodes, edges: cur.edges });
        continue;
      }
      if (cur.edges.length >= maxDepth) continue;

      const outgoing = [...(outAdj.get(tail) ?? [])].sort((a, b) => a.to.localeCompare(b.to));
      for (const edge of outgoing) {
        if (cur.visited.has(edge.to)) continue;
        const nextVisited = new Set(cur.visited);
        nextVisited.add(edge.to);
        queue.push({
          nodes: [...cur.nodes, edge.to],
          edges: [
            ...cur.edges,
            {
              from: edge.from,
              to: edge.to,
              kinds: edge.kinds,
              lines: edge.evidence.map((ev) => ev.span.startLine),
            },
          ],
          visited: nextVisited,
        });
      }
    }
    return results;
  }

  /** 6. get_connected_component */
  getConnectedComponent(nodeId: string, directed = false): string[] {
    const modSet = new Set(this.snapshot.modules.map((m) => m.id));
    if (!modSet.has(nodeId)) return [];
    const visited = new Set<string>([nodeId]);
    const queue = [nodeId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of this.snapshot.edges) {
        if (e.from === cur && !visited.has(e.to) && modSet.has(e.to)) {
          visited.add(e.to);
          queue.push(e.to);
        }
        if (!directed && e.to === cur && !visited.has(e.from) && modSet.has(e.from)) {
          visited.add(e.from);
          queue.push(e.from);
        }
      }
    }
    return Array.from(visited).sort();
  }

  /** 7. find_data_flow (bounded static import/symbol flow; explicitly marks incomplete when blocked) */
  findDataFlow(fromFile: string, toFile: string, symbol?: string, maxDepth = 5): DataFlowResult {
    const paths = this.findPaths(fromFile, toFile, maxDepth, 8);
    const notes: string[] = [];
    const flowPaths: DataFlowStep[][] = [];

    for (const p of paths) {
      const steps: DataFlowStep[] = [];
      let matchesSymbol = !symbol;
      for (const edgeInfo of p.edges) {
        const rawEdge = this.snapshot.edges.find(
          (e) => e.from === edgeInfo.from && e.to === edgeInfo.to,
        );
        const importedSyms = rawEdge?.evidence.flatMap((ev) => ev.symbols) ?? [];
        if (symbol && (importedSyms.includes(symbol) || importedSyms.includes('*') || edgeInfo.kinds.includes('reexport'))) {
          matchesSymbol = true;
        }
        steps.push({
          file: edgeInfo.from,
          symbol: importedSyms[0] ?? symbol ?? '*',
          line: edgeInfo.lines[0] ?? 1,
          via: `${edgeInfo.kinds.join(',')} -> ${edgeInfo.to}`,
        });
      }
      if (matchesSymbol) {
        flowPaths.push(steps);
      }
    }

    const fromUnresolved = this.snapshot.unresolved.filter(
      (u) => u.from === fromFile || u.status === 'dynamic',
    );
    const partialModules = this.snapshot.modules.filter((m) => m.partialParse).map((m) => m.id);
    let completeness: 'complete' | 'incomplete' = 'complete';
    if (fromUnresolved.length > 0 || partialModules.length > 0 || flowPaths.length === 0) {
      completeness = 'incomplete';
      if (fromUnresolved.length > 0) {
        notes.push(`Static data flow may be truncated by ${fromUnresolved.length} unresolved/dynamic reference(s).`);
      }
      if (flowPaths.length === 0) {
        notes.push('No verified static import/re-export flow path found within bounded depth.');
      }
    }

    return {
      fromFile,
      toFile,
      symbol,
      completeness,
      notes,
      paths: flowPaths,
    };
  }

  /** 8. get_dependency_layers */
  getDependencyLayers(): Array<{ layer: number; modules: string[]; hasCycle: boolean }> {
    const modIds = this.snapshot.modules.map((m) => m.id).sort();
    const assigned = new Map<string, number>();
    const outMap = new Map<string, string[]>();
    for (const id of modIds) outMap.set(id, []);
    for (const e of this.snapshot.edges) {
      if (e.from !== e.to && outMap.has(e.from) && outMap.has(e.to)) {
        outMap.get(e.from)!.push(e.to);
      }
    }

    // Kahn-like reverse peel from leaves (out-degree 0 at layer 0)
    const remaining = new Set(modIds);
    const layers: Array<{ layer: number; modules: string[]; hasCycle: boolean }> = [];
    let layerIdx = 0;

    while (remaining.size > 0) {
      const ready: string[] = [];
      for (const id of remaining) {
        const deps = outMap.get(id) ?? [];
        if (deps.every((d) => !remaining.has(d))) {
          ready.push(id);
        }
      }
      if (ready.length === 0) {
        // Remaining nodes form/participate in cycles.
        const cycleMembers = Array.from(remaining).sort();
        layers.push({ layer: layerIdx, modules: cycleMembers, hasCycle: true });
        for (const id of cycleMembers) {
          assigned.set(id, layerIdx);
          remaining.delete(id);
        }
        break;
      }
      ready.sort();
      layers.push({ layer: layerIdx, modules: ready, hasCycle: false });
      for (const id of ready) {
        assigned.set(id, layerIdx);
        remaining.delete(id);
      }
      layerIdx++;
    }
    return layers;
  }

  /** 9. get_high_connectivity_nodes */
  getHighConnectivityNodes(limit = 10): Array<{
    id: string;
    inDegree: number;
    outDegree: number;
    totalDegree: number;
  }> {
    return this.snapshot.modules
      .map((m) => ({
        id: m.id,
        inDegree: m.inDegree,
        outDegree: m.outDegree,
        totalDegree: m.inDegree + m.outDegree,
      }))
      .sort((a, b) => b.totalDegree - a.totalDegree || a.id.localeCompare(b.id))
      .slice(0, Math.max(1, limit));
  }

  /** 10. find_anti_patterns */
  findAntiPatterns(options: { highFanOutThreshold?: number; godModuleThreshold?: number } = {}): ToolkitFinding[] {
    const fanOutLim = options.highFanOutThreshold ?? 8;
    const godLim = options.godModuleThreshold ?? 12;
    const findings: ToolkitFinding[] = [];

    for (const m of this.snapshot.modules) {
      if (m.inDegree + m.outDegree >= godLim) {
        findings.push({
          category: 'high_coupling_hub',
          file: m.id,
          line: 1,
          evidenceKind: 'heuristic',
          completeness: 'complete',
          rationale: `Module has ${m.inDegree} inbound and ${m.outDegree} outbound dependencies (hub threshold ${godLim}).`,
        });
      } else if (m.outDegree >= fanOutLim) {
        findings.push({
          category: 'excessive_fan_out',
          file: m.id,
          line: 1,
          evidenceKind: 'heuristic',
          completeness: 'complete',
          rationale: `Module imports ${m.outDegree} direct internal modules (threshold ${fanOutLim}).`,
        });
      }
    }
    for (const cyc of this.snapshot.cycles) {
      const first = cyc.witnessSteps[0];
      findings.push({
        category: 'circular_dependency',
        file: cyc.members[0] ?? '',
        line: first?.span?.startLine ?? 1,
        evidenceKind: 'static_graph',
        completeness: 'complete',
        rationale: `Cycle among ${cyc.members.length} module(s): ${cyc.witnessPath.join(' -> ')}.`,
        relatedFiles: cyc.members,
      });
    }
    return findings.sort((a, b) => a.file.localeCompare(b.file) || a.category.localeCompare(b.category));
  }

  /** 11. find_circular_dependencies */
  findCircularDependencies(): CycleGroup[] {
    return this.snapshot.cycles;
  }

  /** 12. find_unused_code (heuristic: warns on entry-point/dynamic limits) */
  findUnusedCode(): ToolkitFinding[] {
    const importedSymbolsByTarget = new Map<string, Set<string>>();
    let hasWildcardOrDynamic = this.snapshot.stats.dynamicCount > 0;

    for (const edge of this.snapshot.edges) {
      let set = importedSymbolsByTarget.get(edge.to);
      if (!set) {
        set = new Set();
        importedSymbolsByTarget.set(edge.to, set);
      }
      for (const ev of edge.evidence) {
        for (const s of ev.symbols) {
          set.add(s);
          if (s === '*' || ev.kind === 'dynamic_import' || ev.kind === 'require') {
            hasWildcardOrDynamic = true;
          }
        }
      }
    }

    const out: ToolkitFinding[] = [];
    for (const mod of this.snapshot.modules) {
      const isFrameworkEntry = Boolean(mod.frameworks && mod.frameworks.length > 0);
      if (mod.inDegree === 0 && !isFrameworkEntry && mod.outDegree === 0) {
        out.push({
          category: 'possibly_unused_module',
          file: mod.id,
          line: 1,
          evidenceKind: hasWildcardOrDynamic ? 'incomplete' : 'heuristic',
          completeness: hasWildcardOrDynamic ? 'partial' : 'complete',
          rationale: 'Module has zero inbound or outbound edges and no recognized framework entry-point signal (may still be invoked externally or via CLI/config).',
        });
        continue;
      }

      const used = importedSymbolsByTarget.get(mod.id);
      if (used && !used.has('*')) {
        for (const exp of mod.exports) {
          if (exp.name === 'default') continue;
          if (!used.has(exp.name)) {
            out.push({
              category: 'possibly_unused_export',
              file: mod.id,
              line: exp.span.startLine,
              symbol: exp.name,
              evidenceKind: hasWildcardOrDynamic ? 'incomplete' : 'heuristic',
              completeness: hasWildcardOrDynamic ? 'partial' : 'complete',
              rationale: `Exported symbol '${exp.name}' was not observed in static named-import lists inside this snapshot.`,
            });
          }
        }
      }
    }
    return out;
  }

  /** 13. find_interface_violations (unmatched named imports vs target module exports; tagged incomplete if star re-export exists) */
  findInterfaceViolations(): ToolkitFinding[] {
    const modById = new Map(this.snapshot.modules.map((m) => [m.id, m]));
    const out: ToolkitFinding[] = [];

    for (const edge of this.snapshot.edges) {
      const target = modById.get(edge.to);
      if (!target || target.partialParse) continue;
      const exportNames = new Set(target.exports.map((e) => e.name));
      const hasBarrelReexport = target.exports.some((e) => e.name === '*' || e.kind === 'reexport_all');

      for (const ev of edge.evidence) {
        for (const sym of ev.symbols) {
          if (sym === '*' || sym === 'default') continue;
          if (!exportNames.has(sym)) {
            out.push({
              category: 'symbol_mismatch_candidate',
              file: edge.from,
              line: ev.span.startLine,
              symbol: sym,
              evidenceKind: hasBarrelReexport ? 'incomplete' : 'heuristic',
              completeness: hasBarrelReexport ? 'partial' : 'complete',
              rationale: hasBarrelReexport
                ? `Imported symbol '${sym}' not listed directly on '${edge.to}', though barrel re-exports prevent proving absence.`
                : `Imported symbol '${sym}' from '${edge.to}' was not matched among statically extracted exports.`,
              relatedFiles: [edge.to],
            });
          }
        }
      }
    }

    for (const u of this.snapshot.unresolved) {
      out.push({
        category: 'unresolved_import_boundary',
        file: u.from,
        line: u.span.startLine,
        symbol: u.specifier ?? undefined,
        evidenceKind: 'incomplete',
        completeness: 'incomplete',
        rationale: u.note ?? `Import '${u.specifier ?? '<dynamic>'}' resolved with status '${u.status}'.`,
      });
    }
    return out;
  }

  /** 14. find_similar_structures */
  findSimilarStructures(minJaccard = 0.5): Array<{
    moduleA: string;
    moduleB: string;
    similarity: number;
    sharedDependencies: string[];
  }> {
    const outDeps = new Map<string, Set<string>>();
    for (const m of this.snapshot.modules) outDeps.set(m.id, new Set());
    for (const e of this.snapshot.edges) {
      outDeps.get(e.from)?.add(e.to);
    }

    const ids = this.snapshot.modules.map((m) => m.id).sort();
    const pairs: Array<{
      moduleA: string;
      moduleB: string;
      similarity: number;
      sharedDependencies: string[];
    }> = [];

    for (let i = 0; i < ids.length; i++) {
      const aSet = outDeps.get(ids[i])!;
      if (aSet.size === 0) continue;
      for (let j = i + 1; j < ids.length; j++) {
        const bSet = outDeps.get(ids[j])!;
        if (bSet.size === 0) continue;
        const shared = Array.from(aSet).filter((x) => bSet.has(x)).sort();
        const unionSize = new Set([...aSet, ...bSet]).size;
        const sim = unionSize > 0 ? shared.length / unionSize : 0;
        if (sim >= minJaccard) {
          pairs.push({
            moduleA: ids[i],
            moduleB: ids[j],
            similarity: Number(sim.toFixed(3)),
            sharedDependencies: shared,
          });
        }
      }
    }
    return pairs.sort((a, b) => b.similarity - a.similarity);
  }

  /** 15. find_security_hotspots (strictly defensive review markers with location & rationale) */
  findSecurityHotspots(): ToolkitFinding[] {
    const patterns: Array<{ id: string; regex: RegExp; rationale: string }> = [
      { id: 'dynamic_code_eval', regex: /\b(?:eval|new\s+Function)\s*\(/, rationale: 'Dynamic JS evaluation construct warrants manual input-validation inspection.' },
      { id: 'shell_exec_sink', regex: /\b(?:child_process|execSync|execFile|subprocess\.run|os\.system)\b/, rationale: 'Process execution helper warrants command-argument sanitization review.' },
      { id: 'html_injection_sink', regex: /\bdangerouslySetInnerHTML\b/, rationale: 'Direct HTML insertion API warrants escaping/XSS review.' },
      { id: 'unsafe_deserialization', regex: /\b(?:pickle\.loads|yaml\.load\()\b/, rationale: 'Deserialization helper without safe loader warrants untrusted-input review.' },
      { id: 'sql_concat_hint', regex: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*\$\{/i, rationale: 'Interpolated SQL string template warrants parameterized-query inspection.' },
    ];

    const out: ToolkitFinding[] = [];
    for (const mod of this.snapshot.modules) {
      const src = getSourceText(this.report, mod.id);
      if (!src) continue;
      const lines = src.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        for (const p of patterns) {
          if (p.regex.test(line)) {
            out.push({
              category: `security_hotspot:${p.id}`,
              file: mod.id,
              line: i + 1,
              evidenceKind: 'heuristic',
              completeness: 'partial',
              rationale: p.rationale,
            });
          }
        }
      }
    }
    return out;
  }

  /** 16. find_test_coverage_gaps (distinguishes verified coverage file vs import heuristic) */
  findTestCoverageGaps(coverage?: CoverageEvidenceRecord): ToolkitFinding[] {
    const testModules = this.snapshot.modules.filter((m) =>
      /(?:^|\/)(?:test|tests|__tests__|spec)\/|\.(?:test|spec)\./i.test(m.id),
    );
    const coveredByTestsHeuristic = new Set<string>();
    for (const tm of testModules) {
      for (const e of this.snapshot.edges) {
        if (e.from === tm.id) coveredByTestsHeuristic.add(e.to);
      }
    }

    const out: ToolkitFinding[] = [];
    for (const mod of this.snapshot.modules) {
      if (testModules.some((t) => t.id === mod.id)) continue;

      if (coverage) {
        const lines = coverage.coveredFiles[mod.id];
        if (!lines || lines.length === 0) {
          out.push({
            category: 'untested_module',
            file: mod.id,
            line: 1,
            evidenceKind: 'coverage_file',
            completeness: 'complete',
            rationale: `Coverage artifact (${coverage.producer ?? 'imported'}) recorded zero covered lines for this module.`,
          });
        }
      } else if (!coveredByTestsHeuristic.has(mod.id)) {
        out.push({
          category: 'potential_test_gap',
          file: mod.id,
          line: 1,
          evidenceKind: 'heuristic',
          completeness: 'incomplete',
          rationale: 'Heuristic only (no CI coverage file attached): no test file directly imports this module.',
        });
      }
    }
    return out;
  }

  /** 17. find_external_dependencies */
  findExternalDependencies(packageFilter?: string): ExternalDep[] {
    return this.snapshot.externals.filter(
      (ext) => !packageFilter || ext.packageName.includes(packageFilter),
    );
  }

  /** 18. find_entry_points */
  findEntryPoints(): Array<{
    id: string;
    kind: string;
    frameworks: string[];
    outDegree: number;
  }> {
    return this.snapshot.modules
      .filter((m) => m.inDegree === 0 || (m.frameworks && m.frameworks.length > 0))
      .map((m) => ({
        id: m.id,
        kind: m.frameworks && m.frameworks.length > 0 ? m.frameworks[0].kind : 'root_module',
        frameworks: m.frameworks?.map((f) => `${f.framework}${f.routePath ? `:${f.routePath}` : ''}`) ?? [],
        outDegree: m.outDegree,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** 19. combine_subgraphs */
  combineSubgraphs(name: string, subgraphs: Array<{ nodeIds: string[] }>): SubgraphPayload {
    const combinedNodes = new Set<string>();
    for (const sg of subgraphs) {
      for (const id of sg.nodeIds) combinedNodes.add(id);
    }
    const modules = this.snapshot.modules.filter((m) => combinedNodes.has(m.id));
    const edges = this.snapshot.edges.filter(
      (e) => combinedNodes.has(e.from) && combinedNodes.has(e.to),
    );
    return { name, modules, edges };
  }

  /** 20. build_llm_context */
  buildLlmContext(selection: ContextPackSelection = {}): ContextPackResult {
    return buildContextPack(this.report, selection);
  }

  /** 21. get_statistics */
  getStatistics(): GraphStatistics {
    const languageCounts: Record<string, number> = {};
    const frameworkCounts: Record<string, number> = {};
    let totalDegree = 0;

    for (const m of this.snapshot.modules) {
      languageCounts[m.language] = (languageCounts[m.language] ?? 0) + 1;
      totalDegree += m.inDegree + m.outDegree;
      for (const fw of m.frameworks ?? []) {
        frameworkCounts[fw.framework] = (frameworkCounts[fw.framework] ?? 0) + 1;
      }
    }

    const n = this.snapshot.modules.length;
    const maxEdges = n > 1 ? n * (n - 1) : 1;
    return {
      moduleCount: this.snapshot.stats.moduleCount,
      edgeCount: this.snapshot.stats.edgeCount,
      unresolvedCount: this.snapshot.stats.unresolvedCount,
      dynamicCount: this.snapshot.stats.dynamicCount,
      partialParseCount: this.snapshot.stats.partialParseCount,
      externalPackageCount: this.snapshot.stats.externalPackageCount,
      cycleGroupCount: this.snapshot.stats.cycleGroupCount,
      languageCounts,
      frameworkCounts,
      avgDegree: n > 0 ? Number((totalDegree / n).toFixed(3)) : 0,
      density: n > 1 ? Number((this.snapshot.stats.edgeCount / maxEdges).toFixed(4)) : 0,
    };
  }
}

export function exportGraphJson(report: RepoLabReport): string {
  return JSON.stringify(report, null, 2);
}

export function exportGraphGraphMl(report: RepoLabReport): string {
  const snapshot = getReportSnapshot(report);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
    '  <key id="d_lang" for="node" attr.name="language" attr.type="string"/>',
    '  <key id="d_group" for="node" attr.name="group" attr.type="string"/>',
    '  <key id="d_lines" for="node" attr.name="lineCount" attr.type="int"/>',
    '  <key id="d_kinds" for="edge" attr.name="kinds" attr.type="string"/>',
    '  <key id="d_type_only" for="edge" attr.name="isTypeOnly" attr.type="boolean"/>',
    `  <graph id="${escapeXml(snapshot.meta.repositoryName)}" edgedefault="directed">`,
  ];

  for (const mod of snapshot.modules) {
    lines.push(`    <node id="${escapeXml(mod.id)}">`);
    lines.push(`      <data key="d_lang">${escapeXml(mod.language)}</data>`);
    lines.push(`      <data key="d_group">${escapeXml(mod.group)}</data>`);
    lines.push(`      <data key="d_lines">${mod.lineCount}</data>`);
    lines.push('    </node>');
  }

  for (const edge of snapshot.edges) {
    lines.push(
      `    <edge id="${escapeXml(edge.id)}" source="${escapeXml(edge.from)}" target="${escapeXml(edge.to)}">`,
    );
    lines.push(`      <data key="d_kinds">${escapeXml(edge.kinds.join(','))}</data>`);
    lines.push(`      <data key="d_type_only">${edge.isTypeOnly ? 'true' : 'false'}</data>`);
    lines.push('    </edge>');
  }

  lines.push('  </graph>');
  lines.push('</graphml>');
  return lines.join('\n') + '\n';
}

export function exportGraphCsv(report: RepoLabReport): { nodesCsv: string; edgesCsv: string } {
  const snapshot = getReportSnapshot(report);
  const nodeRows = [
    ['id', 'group', 'language', 'lineCount', 'inDegree', 'outDegree', 'partialParse', 'contentHash'].join(','),
    ...snapshot.modules.map((m) =>
      [
        escapeCsvCell(m.id),
        escapeCsvCell(m.group),
        escapeCsvCell(m.language),
        m.lineCount,
        m.inDegree,
        m.outDegree,
        m.partialParse,
        escapeCsvCell(m.contentHash),
      ].join(','),
    ),
  ];

  const edgeRows = [
    ['id', 'from', 'to', 'kinds', 'isTypeOnly', 'resolutionState', 'evidenceLines'].join(','),
    ...snapshot.edges.map((e) =>
      [
        escapeCsvCell(e.id),
        escapeCsvCell(e.from),
        escapeCsvCell(e.to),
        escapeCsvCell(e.kinds.join('|')),
        e.isTypeOnly,
        escapeCsvCell(e.resolutionState),
        escapeCsvCell(e.evidence.map((ev) => ev.span.startLine).join(';')),
      ].join(','),
    ),
  ];

  return {
    nodesCsv: nodeRows.join('\n') + '\n',
    edgesCsv: edgeRows.join('\n') + '\n',
  };
}
