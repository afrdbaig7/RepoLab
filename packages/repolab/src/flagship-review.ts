import type { DiffReport, RuleFinding } from './types.js';

export interface CiTestRunEntry {
  testId: string;
  name: string;
  command?: string;
  status: 'passed' | 'failed' | 'skipped';
  entryPoint?: string;
  observedFiles: Record<string, number[]>;
}

export interface CiTestEvidenceArtifact {
  schemaVersion: 'repolab.test-evidence.v1';
  commitId: string;
  fileHashes: Record<string, string>;
  producer: string;
  runId: string;
  collectionScope: 'per_test' | 'aggregate_coverage';
  tests: CiTestRunEntry[];
}

export type PathTestEvidenceState =
  | 'observed_changed_range'
  | 'observed_path_unverified_change'
  | 'absent_in_scoped_run'
  | 'stale_evidence'
  | 'unavailable_or_incomplete';

export interface ChangedLineRange {
  file: string;
  startLine: number;
  endLine: number;
  snippet: string;
}

export interface WitnessPathStep {
  from: string;
  to: string;
  kinds: string[];
  snapshot: 'head' | 'base';
  line: number;
}

export interface EntryPointImpactItem {
  entryPoint: string;
  entryKind: string;
  frameworks: string[];
  changedModule: string;
  changeKind: 'edge_changed' | 'behavior_only' | 'added_module' | 'removed_module';
  changedRanges: ChangedLineRange[];
  witnessPath: string[];
  witnessSteps: WitnessPathStep[];
  distance: number;
  owners: string[];
  applicableRules: Array<{ ruleId: string; severity: string; status: string; shortWhy: string }>;
  evidenceState: PathTestEvidenceState;
  evidenceOrigin: 'imported_ci_evidence' | 'none';
  evidenceNotes: string[];
  matchedRuns: Array<{ runId: string; testId: string; name: string; status: string; collectionScope: string }>;
  staleRunsRejected: Array<{ runId: string; reason: string }>;
  disclaimer: string;
}

export interface SuggestedTestCandidate {
  testId: string;
  name: string;
  command: string;
  entryPoint: string;
  reason: string;
  advisoryOnly: true;
}

export interface FlagshipReviewReport {
  schemaVersion: 'repolab.flagship.v1';
  origin: 'existing_head';
  baseCommitId: string;
  headCommitId: string;
  behaviorOnlyModules: string[];
  changedModules: ChangedLineRange[];
  entryPointImpacts: EntryPointImpactItem[];
  suggestedTests: SuggestedTestCandidate[];
  advisoryNotice: string;
  evidenceSummary: {
    observedChangedRange: number;
    observedPathUnverifiedChange: number;
    absentInScopedRun: number;
    staleEvidence: number;
    unavailableOrIncomplete: number;
  };
  completeness: string;
  completenessNotes: string[];
}

export function computeChangedLineRanges(
  baseText: string | undefined,
  headText: string | undefined,
  file: string,
): ChangedLineRange[] {
  const bLines = (baseText ?? '').split(/\r?\n/);
  const hLines = (headText ?? '').split(/\r?\n/);
  const ranges: ChangedLineRange[] = [];

  if (baseText === undefined && headText !== undefined) {
    return [
      {
        file,
        startLine: 1,
        endLine: Math.max(1, hLines.length),
        snippet: hLines.slice(0, 3).join('\n'),
      },
    ];
  }

  let firstDiff = -1;
  const maxLen = Math.max(bLines.length, hLines.length);
  for (let i = 0; i < maxLen; i++) {
    if (bLines[i] !== hLines[i]) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1) return [];

  let endBase = bLines.length - 1;
  let endHead = hLines.length - 1;
  while (endBase > firstDiff && endHead > firstDiff && bLines[endBase] === hLines[endHead]) {
    endBase--;
    endHead--;
  }

  const startLine = firstDiff + 1;
  const endLine = Math.max(startLine, endHead + 1);
  ranges.push({
    file,
    startLine,
    endLine,
    snippet: hLines.slice(startLine - 1, Math.min(endLine, startLine + 4)).join('\n'),
  });
  return ranges;
}

function validateEvidenceFreshness(
  evidence: CiTestEvidenceArtifact,
  report: DiffReport,
  relevantFiles: string[],
): { fresh: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (evidence.commitId !== report.head.meta.commitId) {
    reasons.push(
      `CI run '${evidence.runId}' commit '${evidence.commitId}' does not match head '${report.head.meta.commitId}'.`,
    );
  }
  const modMap = new Map(report.head.modules.map((m) => [m.id, m]));
  for (const file of relevantFiles) {
    const mod = modMap.get(file);
    const providedHash = evidence.fileHashes[file];
    if (mod && providedHash && providedHash !== mod.contentHash) {
      reasons.push(
        `CI run '${evidence.runId}' hash for '${file}' does not match head contentHash.`,
      );
    }
  }
  return { fresh: reasons.length === 0, reasons };
}

function normalizeNodeCoverage(
  evidenceList: CiTestEvidenceArtifact[],
): CiTestEvidenceArtifact[] {
  return evidenceList;
}

/** Convert Node.js built-in V8 coverage JSON into RepoLab test evidence artifact cleanly. */
export function convertNodeV8CoverageToEvidence(options: {
  commitId: string;
  runId: string;
  producer?: string;
  testId: string;
  testName: string;
  command?: string;
  entryPoint?: string;
  status?: 'passed' | 'failed' | 'skipped';
  fileHashes: Record<string, string>;
  observedFiles: Record<string, number[]>;
  collectionScope?: 'per_test' | 'aggregate_coverage';
}): CiTestEvidenceArtifact {
  return {
    schemaVersion: 'repolab.test-evidence.v1',
    commitId: options.commitId,
    fileHashes: options.fileHashes,
    producer: options.producer ?? 'node-v8-coverage',
    runId: options.runId,
    collectionScope: options.collectionScope ?? 'per_test',
    tests: [
      {
        testId: options.testId,
        name: options.testName,
        command: options.command,
        status: options.status ?? 'passed',
        entryPoint: options.entryPoint,
        observedFiles: options.observedFiles,
      },
    ],
  };
}

export function buildFlagshipReview(
  report: DiffReport,
  evidenceArtifacts: CiTestEvidenceArtifact[] = [],
): FlagshipReviewReport {
  const normalizedArtifacts = normalizeNodeCoverage(evidenceArtifacts);
  const headSnap = report.head;
  const baseSnap = report.base;
  const headModMap = new Map(headSnap.modules.map((m) => [m.id, m]));

  const behaviorOnlyModules: string[] = [];
  const changedRangesAll: ChangedLineRange[] = [];
  const rangesByModule = new Map<string, ChangedLineRange[]>();

  for (const mc of report.moduleChanges) {
    const bTxt = report.sources[`${baseSnap.meta.commitId}:${mc.basePath ?? mc.id}`];
    const hTxt = report.sources[`${headSnap.meta.commitId}:${mc.headPath ?? mc.id}`];
    const ranges = computeChangedLineRanges(bTxt, hTxt, mc.id);
    if (ranges.length > 0) {
      changedRangesAll.push(...ranges);
      rangesByModule.set(mc.id, ranges);
    }
    if (mc.change === 'modified' && mc.contentChanged && !mc.edgesChanged) {
      behaviorOnlyModules.push(mc.id);
    }
  }

  for (const ae of report.addedEdges) {
    if (!rangesByModule.has(ae.from)) {
      const evLine = ae.evidence[0]?.span.startLine ?? 1;
      const r: ChangedLineRange = {
        file: ae.from,
        startLine: evLine,
        endLine: evLine,
        snippet: ae.evidence[0]?.rawSnippet ?? '',
      };
      rangesByModule.set(ae.from, [r]);
      changedRangesAll.push(r);
    }
  }

  // Reverse adjacency to trace each changed module back to user-facing entry points
  const revAdj = new Map<string, Array<{ from: string; to: string; kinds: string[]; line: number }>>();
  for (const e of headSnap.edges) {
    const list = revAdj.get(e.to) ?? [];
    list.push({
      from: e.from,
      to: e.to,
      kinds: e.kinds,
      line: e.evidence[0]?.span.startLine ?? 1,
    });
    revAdj.set(e.to, list);
  }

  const isEntryPoint = (id: string) => {
    const m = headModMap.get(id);
    if (!m) return false;
    return m.inDegree === 0 || (m.frameworks && m.frameworks.length > 0);
  };

  const ownerByModule = new Map<string, string[]>();
  for (const [modId, oe] of Object.entries(report.ownership?.modules ?? {})) {
    ownerByModule.set(modId, oe.declaredOwners);
  }

  const findingsByModule = new Map<string, RuleFinding[]>();
  for (const f of report.findings) {
    for (const sr of f.sourceRefs) {
      const list = findingsByModule.get(sr.file) ?? [];
      list.push(f);
      findingsByModule.set(sr.file, list);
    }
  }

  const candidateModules = Array.from(
    new Set([
      ...report.moduleChanges.map((m) => m.id),
      ...report.addedEdges.map((e) => e.from),
      ...report.addedEdges.map((e) => e.to),
    ]),
  ).sort();

  const impacts: EntryPointImpactItem[] = [];
  const seenPairs = new Set<string>();

  for (const modId of candidateModules) {
    if (!headModMap.has(modId)) continue;
    const mc = report.moduleChanges.find((m) => m.id === modId);
    const changeKind: EntryPointImpactItem['changeKind'] = mc
      ? mc.change === 'added'
        ? 'added_module'
        : mc.edgesChanged
          ? 'edge_changed'
          : 'behavior_only'
      : 'edge_changed';

    // BFS reverse toward entry points
    const queue: Array<{ cur: string; path: string[]; steps: WitnessPathStep[] }> = [
      { cur: modId, path: [modId], steps: [] },
    ];
    const visited = new Set<string>([modId]);

    while (queue.length > 0) {
      const state = queue.shift()!;
      if (isEntryPoint(state.cur)) {
        const key = `${state.cur}::${modId}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          const epMod = headModMap.get(state.cur)!;
          const forwardPath = [...state.path].reverse();
          const forwardSteps = [...state.steps].reverse();
          const modRanges = rangesByModule.get(modId) ?? [];

          // Classify test evidence for this entryPoint -> changedModule pair
          const matchedRuns: EntryPointImpactItem['matchedRuns'] = [];
          const staleRunsRejected: EntryPointImpactItem['staleRunsRejected'] = [];
          let anyChangedLineObserved = false;
          let anyPathObserved = false;
          let anyScopedMiss = false;

          for (const art of normalizedArtifacts) {
            const freshness = validateEvidenceFreshness(art, report, [modId, state.cur]);
            if (!freshness.fresh) {
              staleRunsRejected.push({ runId: art.runId, reason: freshness.reasons.join(' ') });
              continue;
            }
            for (const testEntry of art.tests) {
              const epLines = testEntry.observedFiles[state.cur] ?? [];
              const targetLines = testEntry.observedFiles[modId] ?? [];
              const hitChangedRange = modRanges.some((r) =>
                targetLines.some((ln) => ln >= r.startLine && ln <= r.endLine),
              );
              const hitsEntryPoint =
                testEntry.entryPoint === state.cur || epLines.length > 0;

              if (hitChangedRange && (hitsEntryPoint || art.collectionScope === 'aggregate_coverage')) {
                anyChangedLineObserved = true;
                matchedRuns.push({
                  runId: art.runId,
                  testId: testEntry.testId,
                  name: testEntry.name,
                  status: testEntry.status,
                  collectionScope: art.collectionScope,
                });
              } else if (hitsEntryPoint || (art.collectionScope === 'aggregate_coverage' && targetLines.length > 0)) {
                anyPathObserved = true;
                matchedRuns.push({
                  runId: art.runId,
                  testId: testEntry.testId,
                  name: testEntry.name,
                  status: testEntry.status,
                  collectionScope: art.collectionScope,
                });
              } else {
                anyScopedMiss = true;
              }
            }
          }

          let evidenceState: PathTestEvidenceState;
          const notes: string[] = [];
          if (anyChangedLineObserved) {
            evidenceState = 'observed_changed_range';
            notes.push('Matching revision CI run observed execution inside the changed source line range.');
          } else if (anyPathObserved) {
            evidenceState = 'observed_path_unverified_change';
            notes.push('CI run observed part of the path, though not the exact changed line range.');
          } else if (anyScopedMiss) {
            evidenceState = 'absent_in_scoped_run';
            notes.push('Scoped CI tests ran on this revision without reaching the changed line range.');
          } else if (staleRunsRejected.length > 0) {
            evidenceState = 'stale_evidence';
            notes.push('Only stale CI evidence (mismatched commit or file hash) was supplied; excluded from current proof.');
          } else {
            evidenceState = 'unavailable_or_incomplete';
            notes.push('No CI test evidence covers this entry-point impact path on the head revision.');
          }

          const owners = Array.from(
            new Set([
              ...(ownerByModule.get(state.cur) ?? []),
              ...(ownerByModule.get(modId) ?? []),
            ]),
          );
          const applicableRules = Array.from(
            new Map(
              [...(findingsByModule.get(state.cur) ?? []), ...(findingsByModule.get(modId) ?? [])].map(
                (f) => [
                  f.id,
                  { ruleId: f.ruleId, severity: f.severity, status: f.status, shortWhy: f.shortWhy },
                ],
              ),
            ).values(),
          );

          impacts.push({
            entryPoint: state.cur,
            entryKind: epMod.frameworks?.[0]?.kind ?? 'root_module',
            frameworks: epMod.frameworks?.map((f) => `${f.framework}${f.routePath ? `:${f.routePath}` : ''}`) ?? [],
            changedModule: modId,
            changeKind,
            changedRanges: modRanges,
            witnessPath: forwardPath,
            witnessSteps: forwardSteps,
            distance: forwardSteps.length,
            owners,
            applicableRules,
            evidenceState,
            evidenceOrigin: matchedRuns.length > 0 || staleRunsRejected.length > 0 ? 'imported_ci_evidence' : 'none',
            evidenceNotes: notes,
            matchedRuns,
            staleRunsRejected,
            disclaimer:
              'Static graph imports establish structural reachability only; passing CI assertions establish recorded test behavior.',
          });
        }
      }

      if (state.steps.length >= 10) continue;
      for (const rev of revAdj.get(state.cur) ?? []) {
        if (visited.has(rev.from)) continue;
        visited.add(rev.from);
        queue.push({
          cur: rev.from,
          path: [...state.path, rev.from],
          steps: [
            ...state.steps,
            {
              from: rev.from,
              to: rev.to,
              kinds: rev.kinds,
              snapshot: 'head',
              line: rev.line,
            },
          ],
        });
      }
    }
  }

  impacts.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.entryPoint.localeCompare(b.entryPoint) ||
      a.changedModule.localeCompare(b.changedModule),
  );

  // Advisory test suggestions derived from explicit entryPoint mappings, historical runs, or test-file graph edges
  const suggestedTests: SuggestedTestCandidate[] = [];
  const seenTestIds = new Set<string>();
  const testMods = headSnap.modules.filter((m) =>
    /(?:^|\/)(?:test|tests|__tests__|spec)\/|\.(?:test|spec)\./i.test(m.id),
  );

  for (const imp of impacts) {
    if (imp.evidenceState === 'observed_changed_range') continue;

    // 1. Check historical/other runs matching entryPoint or changedModule
    for (const art of normalizedArtifacts) {
      for (const tc of art.tests) {
        if (seenTestIds.has(`${imp.entryPoint}:${tc.testId}`)) continue;
        const relEp = tc.entryPoint === imp.entryPoint;
        const touchedMod = Boolean(tc.observedFiles[imp.changedModule]?.length);
        if (relEp || touchedMod) {
          seenTestIds.add(`${imp.entryPoint}:${tc.testId}`);
          suggestedTests.push({
            testId: tc.testId,
            name: tc.name,
            command: tc.command ?? `npx vitest run -t "${tc.name}"`,
            entryPoint: imp.entryPoint,
            reason: relEp
              ? `Mapped to impacted entry point '${imp.entryPoint}'.`
              : `Historically observed '${imp.changedModule}'.`,
            advisoryOnly: true,
          });
        }
      }
    }

    // 2. Check existing test files importing entryPoint or changedModule
    for (const tm of testMods) {
      const importsImpacted = headSnap.edges.some(
        (e) => e.from === tm.id && (e.to === imp.entryPoint || e.to === imp.changedModule),
      );
      if (importsImpacted && !seenTestIds.has(`${imp.entryPoint}:${tm.id}`)) {
        seenTestIds.add(`${imp.entryPoint}:${tm.id}`);
        suggestedTests.push({
          testId: tm.id,
          name: tm.id,
          command: `npx vitest run ${tm.id}`,
          entryPoint: imp.entryPoint,
          reason: `Test file imports '${imp.entryPoint}' or changed module '${imp.changedModule}'.`,
          advisoryOnly: true,
        });
      }
    }
  }

  return {
    schemaVersion: 'repolab.flagship.v1',
    origin: 'existing_head',
    baseCommitId: baseSnap.meta.commitId,
    headCommitId: headSnap.meta.commitId,
    behaviorOnlyModules,
    changedModules: changedRangesAll,
    entryPointImpacts: impacts,
    suggestedTests,
    advisoryNotice:
      'Test suggestions are strictly advisory; RepoLab never automatically narrows CI test execution.',
    evidenceSummary: {
      observedChangedRange: impacts.filter((i) => i.evidenceState === 'observed_changed_range').length,
      observedPathUnverifiedChange: impacts.filter(
        (i) => i.evidenceState === 'observed_path_unverified_change',
      ).length,
      absentInScopedRun: impacts.filter((i) => i.evidenceState === 'absent_in_scoped_run').length,
      staleEvidence: impacts.filter((i) => i.evidenceState === 'stale_evidence').length,
      unavailableOrIncomplete: impacts.filter(
        (i) => i.evidenceState === 'unavailable_or_incomplete',
      ).length,
    },
    completeness: report.completeness,
    completenessNotes: report.completenessNotes,
  };
}

export interface RuntimePluginEvidenceV2 {
  schemaVersion: 'repolab.runtime.v2';
  commitId: string;
  scenario: string;
  toxiproxyEnabled: boolean;
  otelTraceId?: string;
  baseline: { status: 'passed' | 'failed'; durationMs: number };
  faultOutcome: { faultType: string; recovered: boolean; durationMs: number };
}

export interface FlagshipWithRuntimeReport extends FlagshipReviewReport {
  runtimeObservations: Array<
    RuntimePluginEvidenceV2 & {
      origin: 'local_runtime_plugin';
      revisionMatched: boolean;
      staleNote?: string;
    }
  >;
}

/**
 * Attach local v2 runtime supervisor evidence separately from imported CI observations.
 */
export function attachRuntimePluginEvidence(
  flagship: FlagshipReviewReport,
  runtimeArtifacts: RuntimePluginEvidenceV2[],
): FlagshipWithRuntimeReport {
  return {
    ...flagship,
    runtimeObservations: runtimeArtifacts.map((rt) => {
      const matched = rt.commitId === flagship.headCommitId;
      return {
        ...rt,
        origin: 'local_runtime_plugin',
        revisionMatched: matched,
        ...(matched
          ? {}
          : {
              staleNote: `Runtime plugin run commit '${rt.commitId}' differs from head '${flagship.headCommitId}'.`,
            }),
      };
    }),
  };
}
