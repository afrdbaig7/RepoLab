export type RelationKind =
  | 'import'
  | 'import_type'
  | 'import_side_effect'
  | 'reexport'
  | 'reexport_type'
  | 'dynamic_import'
  | 'require'
  | 'import_equals'
  | 'dynamic_unresolvable';

export type ResolutionStatus =
  | 'resolved'
  | 'external'
  | 'unresolved'
  | 'dynamic'
  | 'unsupported';

export interface SourceSpan {
  byteStart: number;
  byteEnd: number;
  utf16Start: number;
  utf16End: number;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export interface ExportedSymbol {
  name: string;
  kind: string;
  isTypeOnly: boolean;
  span: SourceSpan;
}

export interface ParseDiagnostic {
  message: string;
  severity: string;
  span?: SourceSpan | null;
}

export interface ExcludedFile {
  path: string;
  reason: string;
  detail: string | null;
}

export interface FrameworkSignal {
  framework: string;
  kind: string;
  routePath?: string | null;
  semanticLevel: string;
  note: string;
}

export interface IntakeProvenance {
  intakeKind: string;
  contentIdentity: string;
  verifiedCommit?: string | null;
  repositoryUrl?: string | null;
}

export interface SnapshotMeta {
  commitId: string;
  refName: string;
  repositoryName: string;
  originUrl: string | null;
  configFingerprint: string;
  analyzerVersion: string;
  completeness: string;
  completenessNotes: string[];
  provenance?: IntakeProvenance | null;
  frameworksDetected?: string[];
}

export interface ModuleNode {
  id: string;
  group: string;
  language: string;
  contentHash: string;
  lineCount: number;
  partialParse: boolean;
  exports: ExportedSymbol[];
  diagnostics: ParseDiagnostic[];
  frameworks?: FrameworkSignal[];
  inDegree: number;
  outDegree: number;
}

export interface ImportEvidence {
  specifier: string;
  kind: RelationKind;
  isTypeOnly: boolean;
  symbols: string[];
  sourcePath: string;
  contentHash: string;
  span: SourceSpan;
  rawSnippet: string;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kinds: RelationKind[];
  isTypeOnly: boolean;
  resolutionState: ResolutionStatus;
  evidence: ImportEvidence[];
}

export interface UnresolvedRef {
  from: string;
  specifier?: string | null;
  kind: RelationKind;
  status: ResolutionStatus;
  note?: string | null;
  span: SourceSpan;
  rawSnippet: string;
}

export interface ExternalDep {
  packageName: string;
  importers: string[];
  referenceCount: number;
}

export interface CycleStep {
  from: string;
  to: string;
  isNewEdge: boolean;
  span?: SourceSpan | null;
  specifier?: string | null;
}

export interface CycleGroup {
  id: string;
  members: string[];
  isSelfLoop: boolean;
  witnessPath: string[];
  witnessSteps: CycleStep[];
}

export interface SnapshotStats {
  moduleCount: number;
  edgeCount: number;
  unresolvedCount: number;
  dynamicCount: number;
  partialParseCount: number;
  excludedCount: number;
  externalPackageCount: number;
  cycleGroupCount: number;
}

export interface SnapshotGraph {
  schemaVersion: string;
  meta: SnapshotMeta;
  modules: ModuleNode[];
  edges: GraphEdge[];
  unresolved: UnresolvedRef[];
  externals: ExternalDep[];
  excluded: ExcludedFile[];
  cycles: CycleGroup[];
  stats: SnapshotStats;
}

export interface SourceRef {
  file: string;
  span?: SourceSpan | null;
  label?: string | null;
}

export type Severity = 'blocking' | 'advisory';
export type EvidenceLevel = 'confirmed' | 'incomplete';
export type RuleOrigin = 'approved_rule' | 'candidate_rule';
export type FindingDisposition = 'none' | 'baselined' | 'ignored' | 'ignored_expired';

export interface RuleFinding {
  id: string;
  fingerprint?: string;
  ruleId: string;
  ruleType: string;
  status: 'new' | 'existing' | 'resolved';
  severity?: Severity;
  evidence?: EvidenceLevel;
  evidenceNotes?: string[];
  origin?: RuleOrigin;
  disposition?: FindingDisposition;
  matchedIgnoreId?: string | null;
  mode: string;
  shortWhy: string;
  explanation: string;
  edgeId?: string | null;
  from?: string | null;
  to?: string | null;
  cycleId?: string | null;
  cycleWitness: CycleStep[];
  sourceRefs: SourceRef[];
}

export interface IgnoreEvaluation {
  id: string;
  ruleId: string;
  status: 'matched' | 'expired' | 'unmatched';
  reason: string;
  expires?: string | null;
  matchedFindingIds: string[];
}

export interface ProposedPolicyChange {
  file: string;
  changeType: 'added' | 'modified' | 'removed';
  summary: string;
}

export interface ModuleOwnership {
  moduleId: string;
  declaredOwners: string[];
  matchedPattern?: string | null;
  sourceFile?: string | null;
  sourceLine?: number | null;
  status: 'owned' | 'unmatched';
}

export interface OwnershipSummary {
  sourceFile?: string | null;
  policyRevision: string;
  uniqueOwners: string[];
  coverageNotes: string[];
  modules: Record<string, ModuleOwnership>;
}

export interface ImpactWitnessStep {
  from: string;
  to: string;
  span?: SourceSpan | null;
  specifier?: string | null;
}

export interface ImpactEntryPointHit {
  entryPoint: string;
  entryPointKind: string;
  snapshot: 'head' | 'base';
  distance: number;
  witnessPath: string[];
  witnessSteps: ImpactWitnessStep[];
  declaredOwners: string[];
}

export interface ModuleBlastRadius {
  changedModule: string;
  changeKind: string;
  snapshotScopes: string[];
  impactedEntryPoints: ImpactEntryPointHit[];
  truncated: boolean;
}

export interface BlastRadiusReport {
  label: string;
  completeness: string;
  unresolvedCount: number;
  dynamicCount: number;
  maxVisitedLimit: number;
  maxPathsPerModule: number;
  truncatedAny: boolean;
  impacts: ModuleBlastRadius[];
}

export interface PolicyEvaluationMeta {
  policyRevision: string;
  policyFingerprint: string;
  enforce: boolean;
  strictIncomplete: boolean;
  baselineStatus: string;
  baselineRevision?: string | null;
  baselineNote?: string | null;
  proposedPolicyChanges: ProposedPolicyChange[];
  ignoreEvaluations: IgnoreEvaluation[];
  policyPassed: boolean;
  exitCode: number;
}

export interface RenameMapping {
  fromBase: string;
  toHead: string;
  status: string;
}

export interface DiffEdge {
  id: string;
  from: string;
  to: string;
  change: 'added' | 'removed';
  kinds: RelationKind[];
  isTypeOnly: boolean;
  evidence: ImportEvidence[];
}

export interface ModuleChange {
  id: string;
  change: 'added' | 'removed' | 'modified';
  contentChanged: boolean;
  edgesChanged: boolean;
  basePath?: string | null;
  headPath?: string | null;
}

export interface CycleDiff {
  id: string;
  classification: 'new' | 'expanded' | 'existing' | 'shrunk' | 'resolved';
  members: string[];
  isSelfLoop: boolean;
  witnessPath: string[];
  witnessSteps: CycleStep[];
  closingEdge?: CycleStep | null;
}

export interface DiffStats {
  addedModules: number;
  removedModules: number;
  modifiedModules: number;
  addedEdges: number;
  removedEdges: number;
  unchangedEdges: number;
  newCycles: number;
  existingCycles: number;
  resolvedCycles: number;
  newFindings: number;
  existingFindings: number;
  resolvedFindings: number;
  baselinedFindings?: number;
  ignoredFindings?: number;
  expiredIgnoredFindings?: number;
  blockingNewFindings?: number;
  advisoryFindings?: number;
  incompleteFindings?: number;
}

export interface DiffReport {
  schemaVersion: string;
  mode: 'diff';
  analyzerVersion: string;
  base: SnapshotGraph;
  head: SnapshotGraph;
  renames: RenameMapping[];
  ambiguousRenames: string[];
  moduleChanges: ModuleChange[];
  addedEdges: DiffEdge[];
  removedEdges: DiffEdge[];
  cycleDiffs: CycleDiff[];
  findings: RuleFinding[];
  rulesEvaluated: Array<Record<string, unknown>>;
  stats: DiffStats;
  completeness: string;
  completenessNotes: string[];
  policy?: PolicyEvaluationMeta | null;
  ownership?: OwnershipSummary | null;
  blastRadius?: BlastRadiusReport | null;
  sources: Record<string, string>;
}

export interface OpenReport {
  schemaVersion: string;
  mode: 'open';
  analyzerVersion: string;
  snapshot: SnapshotGraph;
  sources: Record<string, string>;
}

export type RepoLabReport = OpenReport | DiffReport;

export interface SelectedLocation {
  file: string;
  snapshotSide: 'head' | 'base';
  span?: SourceSpan | null;
}
