import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { detectGitRenames, loadGitSnapshot, type GitSnapshotData } from './git.js';
import {
  computeContentIdentity,
  loadGitHubSnapshot,
  loadLocalDirectorySnapshot,
  loadZipBufferSnapshot,
  type SnapshotIntakeResult,
} from './intake.js';
import { loadNativeBinding } from './native.js';
import { resolvePythonImports } from './py-resolver.js';
import {
  computePolicyFingerprint,
  DEFAULT_RULE_SET,
  detectProposedPolicyChanges,
  loadBaselineFromDisk,
  loadIgnoreFromDisk,
  loadRuleSet,
  parseIgnoreYaml,
  validateBaselineFile,
  validateRuleSet,
} from './rules-io.js';
import { SnapshotTsResolver } from './ts-resolver.js';
import type {
  BaselineFile,
  DiffReport,
  IgnoreFile,
  OpenReport,
  PolicyOptions,
  RuleSet,
  RuleSuggestionsReport,
  SnapshotGraph,
  SnapshotMeta,
} from './types.js';

export function analyzeSnapshotData(
  snapshot: GitSnapshotData | SnapshotIntakeResult,
): {
  graphJson: string;
  graph: SnapshotGraph;
  sources: Record<string, string>;
} {
  const native = loadNativeBinding();
  const extractions = native.extractImports(snapshot.sourceFiles);

  const pyExtractions = extractions.filter(
    (e) => e.language === 'python' || e.language === 'notebook_python',
  );
  const jsTsExtractions = extractions.filter(
    (e) => e.language !== 'python' && e.language !== 'notebook_python',
  );

  const resolver = new SnapshotTsResolver(snapshot.sourceFiles, snapshot.configFiles);
  const analyzedSet = new Set(snapshot.sourceFiles.map((f) => f.path));
  const jsResolutions = resolver.resolveAll(jsTsExtractions);
  const pyResolutions = resolvePythonImports(pyExtractions, analyzedSet);
  const resolutions = [...jsResolutions, ...pyResolutions];

  const provenance =
    'provenance' in snapshot
      ? snapshot.provenance
      : {
          intakeKind: 'git' as const,
          contentIdentity: computeContentIdentity(snapshot.sourceFiles, snapshot.configFiles),
          verifiedCommit: snapshot.commitId,
          repositoryUrl: snapshot.originUrl,
        };

  const meta: SnapshotMeta = {
    commitId: snapshot.commitId,
    refName: snapshot.refName,
    repositoryName: snapshot.repositoryName,
    originUrl: snapshot.originUrl,
    configFingerprint: resolver.configFingerprint,
    analyzerVersion: native.engineVersion(),
    completeness: 'complete',
    completenessNotes: snapshot.extraNotes,
    provenance,
    frameworksDetected: [],
  };

  const graphJson = native.buildSnapshotGraphJson(
    JSON.stringify(meta),
    extractions,
    JSON.stringify(resolutions),
    JSON.stringify(snapshot.excluded),
  );
  const graph = JSON.parse(graphJson) as SnapshotGraph;

  const sources: Record<string, string> = {};
  for (const f of snapshot.sourceFiles) {
    sources[`${snapshot.commitId}:${f.path}`] = f.content;
  }

  return { graphJson, graph, sources };
}

export function buildOpenReportFromIntake(snapshot: GitSnapshotData | SnapshotIntakeResult): OpenReport {
  const native = loadNativeBinding();
  const { graph, sources } = analyzeSnapshotData(snapshot);
  return {
    schemaVersion: graph.schemaVersion,
    mode: 'open',
    analyzerVersion: native.engineVersion(),
    snapshot: graph,
    sources,
  };
}

export function analyzeLocalDirectory(options: {
  dirPath: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}): OpenReport {
  const snap = loadLocalDirectorySnapshot(options.dirPath, {
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
  return buildOpenReportFromIntake(snap);
}

export async function analyzeZipArchive(options: {
  zipPath?: string;
  zipBuffer?: Buffer;
  archiveName?: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}): Promise<OpenReport> {
  const buf = options.zipBuffer ?? readFileSync(path.resolve(options.zipPath!));
  const name =
    options.archiveName ?? (options.zipPath ? path.basename(options.zipPath) : 'archive.zip');
  const snap = await loadZipBufferSnapshot(buf, {
    archiveName: name,
    intakeKind: 'zip',
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
  return buildOpenReportFromIntake(snap);
}

export async function analyzeGitHubRepo(options: {
  urlOrSlug: string;
  ref?: string;
  token?: string;
  apiBaseUrl?: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}): Promise<{ report: OpenReport; isPrivate: boolean }> {
  const { snapshot, isPrivate, stars, language } = await loadGitHubSnapshot(options);
  return {
    report: { ...buildOpenReportFromIntake(snapshot), github: { stars, language } },
    isPrivate,
  };
}

export function analyzeOpen(options: {
  repoPath: string;
  refName?: string;
  forceDirectory?: boolean;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}): OpenReport {
  const absRepo = path.resolve(options.repoPath);
  if (options.forceDirectory || !existsSync(path.join(absRepo, '.git'))) {
    return analyzeLocalDirectory({
      dirPath: absRepo,
      maxFileBytes: options.maxFileBytes,
      maxSourceFiles: options.maxSourceFiles,
    });
  }
  const refName = options.refName ?? 'HEAD';
  const snap = loadGitSnapshot(absRepo, refName, {
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
  return buildOpenReportFromIntake(snap);
}

function loadPolicyArtifactsFromSnapshot(
  absRepo: string,
  policySnap: GitSnapshotData,
  headSnap: GitSnapshotData,
  options: {
    enforce: boolean;
    rulesPath?: string;
    baselinePath?: string;
    ignorePath?: string;
  },
): {
  ruleSet: RuleSet;
  baseline: BaselineFile | null;
  ignores: IgnoreFile | null;
  policyRevision: string;
} {
  let ruleSet: RuleSet;
  let policyRevision = policySnap.commitId;

  if (options.rulesPath) {
    ruleSet = loadRuleSet(absRepo, options.rulesPath);
  } else {
    const trustedRuleText =
      policySnap.configFiles.get('.repolab/rules.json') ??
      policySnap.configFiles.get('repolab.rules.json');
    if (trustedRuleText) {
      ruleSet = validateRuleSet(
        JSON.parse(trustedRuleText),
        `${policySnap.commitId.slice(0, 7)}:.repolab/rules.json`,
      );
    } else if (!options.enforce) {
      const headRuleText =
        headSnap.configFiles.get('.repolab/rules.json') ??
        headSnap.configFiles.get('repolab.rules.json');
      if (headRuleText) {
        ruleSet = validateRuleSet(JSON.parse(headRuleText), 'head:.repolab/rules.json');
        policyRevision = headSnap.commitId;
      } else {
        ruleSet = loadRuleSet(absRepo, undefined);
      }
    } else {
      ruleSet = DEFAULT_RULE_SET;
    }
  }

  let baseline: BaselineFile | null = null;
  if (options.baselinePath) {
    baseline = loadBaselineFromDisk(options.baselinePath);
  } else {
    const trustedBaselineText = policySnap.configFiles.get('.repolab/baseline.json');
    if (trustedBaselineText) {
      baseline = validateBaselineFile(
        JSON.parse(trustedBaselineText),
        `${policySnap.commitId.slice(0, 7)}:.repolab/baseline.json`,
      );
    }
  }

  let ignores: IgnoreFile | null = null;
  if (options.ignorePath) {
    ignores = loadIgnoreFromDisk(options.ignorePath);
  } else {
    const trustedIgnoreText =
      policySnap.configFiles.get('.repolab/ignore.yml') ??
      policySnap.configFiles.get('.repolab/ignore.yaml');
    if (trustedIgnoreText) {
      ignores = parseIgnoreYaml(
        trustedIgnoreText,
        `${policySnap.commitId.slice(0, 7)}:.repolab/ignore.yml`,
      );
    }
  }

  return { ruleSet, baseline, ignores, policyRevision };
}

export interface AnalyzeDiffOptions {
  repoPath: string;
  baseRef: string;
  headRef: string;
  rulesPath?: string;
  baselinePath?: string;
  ignorePath?: string;
  policyRef?: string;
  enforce?: boolean;
  strictIncomplete?: boolean;
  evalDate?: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}

export function diffPreparedSnapshots(
  absRepo: string | null,
  baseSnap: GitSnapshotData,
  headSnap: GitSnapshotData,
  policySnap: GitSnapshotData,
  options: Omit<AnalyzeDiffOptions, 'repoPath' | 'baseRef' | 'headRef'>,
): DiffReport {
  const native = loadNativeBinding();
  const enforce = Boolean(options.enforce);
  const strictIncomplete = Boolean(options.strictIncomplete);

  const { ruleSet, baseline, ignores, policyRevision } = loadPolicyArtifactsFromSnapshot(
    absRepo ?? process.cwd(),
    policySnap,
    headSnap,
    {
      enforce: enforce || Boolean(options.policyRef),
      rulesPath: options.rulesPath,
      baselinePath: options.baselinePath,
      ignorePath: options.ignorePath,
    },
  );

  const policyFingerprint = computePolicyFingerprint(ruleSet, ignores);
  const proposedPolicyChanges = detectProposedPolicyChanges(
    policySnap.configFiles,
    headSnap.configFiles,
  );
  const evalDate = options.evalDate ?? new Date().toISOString().slice(0, 10);

  let codeownersFile: string | null = null;
  let codeownersContent: string | null = null;
  for (const candidate of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const content = policySnap.configFiles.get(candidate);
    if (content !== undefined) {
      codeownersFile = candidate;
      codeownersContent = content;
      break;
    }
  }

  const policyOptions: PolicyOptions = {
    enforce,
    strictIncomplete,
    policyRevision,
    policyFingerprint,
    evalDate,
    baseline,
    ignores,
    proposedPolicyChanges,
    codeownersFile,
    codeownersContent,
  };

  const baseAnalyzed = analyzeSnapshotData(baseSnap);
  const headAnalyzed = analyzeSnapshotData(headSnap);

  const { renames, ambiguous } =
    absRepo && !baseSnap.commitId.startsWith('overlay:') && !headSnap.commitId.startsWith('overlay:')
      ? detectGitRenames(absRepo, baseSnap.commitId, headSnap.commitId)
      : { renames: [], ambiguous: [] };

  const combinedSources: Record<string, string> = {
    ...baseAnalyzed.sources,
    ...headAnalyzed.sources,
  };

  const diffJson = native.diffSnapshotsWithPolicyJson(
    baseAnalyzed.graphJson,
    headAnalyzed.graphJson,
    JSON.stringify(ruleSet),
    JSON.stringify(renames),
    JSON.stringify(ambiguous),
    JSON.stringify(combinedSources),
    JSON.stringify(policyOptions),
  );

  return JSON.parse(diffJson) as DiffReport;
}

export function analyzeDiff(options: AnalyzeDiffOptions): DiffReport {
  const absRepo = path.resolve(options.repoPath);
  const baseSnap = loadGitSnapshot(absRepo, options.baseRef, {
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
  const headSnap = loadGitSnapshot(absRepo, options.headRef, {
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });

  const policySnap =
    options.policyRef && options.policyRef !== options.baseRef
      ? loadGitSnapshot(absRepo, options.policyRef, {
          maxFileBytes: options.maxFileBytes,
          maxSourceFiles: options.maxSourceFiles,
        })
      : baseSnap;

  return diffPreparedSnapshots(absRepo, baseSnap, headSnap, policySnap, options);
}

export interface BaselineDiffResult {
  baseline: BaselineFile;
  addedEntries: number;
  removedEntries: number;
  retainedEntries: number;
  existingBaselinePath: string | null;
}

export function generateBaseline(options: {
  repoPath: string;
  refName?: string;
  rulesPath?: string;
}): BaselineDiffResult {
  const absRepo = path.resolve(options.repoPath);
  const refName = options.refName ?? 'HEAD';
  const native = loadNativeBinding();

  const snap = loadGitSnapshot(absRepo, refName);
  const { graphJson } = analyzeSnapshotData(snap);

  let ruleSet: RuleSet;
  if (options.rulesPath) {
    ruleSet = loadRuleSet(absRepo, options.rulesPath);
  } else {
    const snapRuleText =
      snap.configFiles.get('.repolab/rules.json') ??
      snap.configFiles.get('repolab.rules.json');
    ruleSet = snapRuleText
      ? validateRuleSet(JSON.parse(snapRuleText), `${snap.commitId.slice(0, 7)}:.repolab/rules.json`)
      : loadRuleSet(absRepo, undefined);
  }

  const ignoreText =
    snap.configFiles.get('.repolab/ignore.yml') ?? snap.configFiles.get('.repolab/ignore.yaml');
  const ignores = ignoreText ? parseIgnoreYaml(ignoreText, 'snapshot:.repolab/ignore.yml') : null;
  const policyFingerprint = computePolicyFingerprint(ruleSet, ignores);

  const generatedJson = native.generateBaselineJson(
    graphJson,
    JSON.stringify(ruleSet),
    policyFingerprint,
    new Date().toISOString().slice(0, 10),
  );
  const baseline = JSON.parse(generatedJson) as BaselineFile;

  const existingPath = path.join(absRepo, '.repolab', 'baseline.json');
  let addedEntries = baseline.entries.length;
  let removedEntries = 0;
  let retainedEntries = 0;

  if (existsSync(existingPath)) {
    const existing = validateBaselineFile(
      JSON.parse(readFileSync(existingPath, 'utf8')),
      existingPath,
    );
    const oldSet = new Set(existing.entries.map((e) => e.fingerprint));
    const newSet = new Set(baseline.entries.map((e) => e.fingerprint));
    retainedEntries = baseline.entries.filter((e) => oldSet.has(e.fingerprint)).length;
    addedEntries = baseline.entries.filter((e) => !oldSet.has(e.fingerprint)).length;
    removedEntries = existing.entries.filter((e) => !newSet.has(e.fingerprint)).length;
  }

  return {
    baseline,
    addedEntries,
    removedEntries,
    retainedEntries,
    existingBaselinePath: existsSync(existingPath) ? existingPath : null,
  };
}

export function suggestRules(options: {
  repoPath: string;
  refName?: string;
  rulesPath?: string;
}): RuleSuggestionsReport {
  const absRepo = path.resolve(options.repoPath);
  const refName = options.refName ?? 'HEAD';
  const native = loadNativeBinding();

  const snap = loadGitSnapshot(absRepo, refName);
  const { graphJson } = analyzeSnapshotData(snap);

  let existingRules: RuleSet | null = null;
  if (options.rulesPath) {
    existingRules = loadRuleSet(absRepo, options.rulesPath);
  } else {
    const snapRuleText =
      snap.configFiles.get('.repolab/rules.json') ??
      snap.configFiles.get('repolab.rules.json');
    if (snapRuleText) {
      existingRules = validateRuleSet(
        JSON.parse(snapRuleText),
        `${snap.commitId.slice(0, 7)}:.repolab/rules.json`,
      );
    }
  }

  const outJson = native.suggestCandidateRulesJson(
    graphJson,
    existingRules ? JSON.stringify(existingRules) : '',
  );
  return JSON.parse(outJson) as RuleSuggestionsReport;
}
