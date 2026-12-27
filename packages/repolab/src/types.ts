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

export interface ExtractedImport {
  index: number;
  specifier?: string | null;
  kind: RelationKind;
  isTypeOnly: boolean;
  symbols: string[];
  span: SourceSpan;
  rawSnippet: string;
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

export interface FrameworkSignal {
  framework: string;
  kind: string;
  routePath?: string | null;
  semanticLevel: string;
  note: string;
}

export interface IntakeProvenance {
  intakeKind: 'git' | 'local_dir' | 'zip' | 'github';
  contentIdentity: string;
  verifiedCommit?: string | null;
  repositoryUrl?: string | null;
}

export interface FileExtraction {
  path: string;
  contentHash: string;
  language: string;
  lineCount: number;
  byteLength: number;
  partialParse: boolean;
  imports: ExtractedImport[];
  exports: ExportedSymbol[];
  diagnostics: ParseDiagnostic[];
  frameworks?: FrameworkSignal[];
}

export interface ResolvedImportInput {
  fromFile: string;
  importIndex: number;
  status: ResolutionStatus;
  resolvedPath: string | null;
  externalPackage: string | null;
  resolutionNote: string | null;
}

export interface ExcludedFile {
  path: string;
  reason: string;
  detail: string | null;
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

export type Severity = 'blocking' | 'advisory';
export type EvidenceLevel = 'confirmed' | 'incomplete';
export type RuleOrigin = 'approved_rule' | 'candidate_rule';
export type FindingDisposition = 'none' | 'baselined' | 'ignored' | 'ignored_expired';

export interface RuleExampleFixture {
  name: string;
  allowed: boolean;
  files: Record<string, string>;
  unchecked?: boolean;
}

export interface RuleAdrMetadata {
  owner?: string;
  rationale?: string;
  approvedAt?: string;
}

export type RuleDefinition =
  | {
      id: string;
      type: 'forbid_import';
      from: string[];
      to: string[];
      severity?: Severity;
      includeTypeOnly?: boolean;
      reason?: string;
      description?: string;
      adr?: RuleAdrMetadata;
      examples?: RuleExampleFixture[];
    }
  | {
      id: string;
      type: 'no_new_cycles';
      severity?: Severity;
      includeTypeOnly?: boolean;
      reason?: string;
      description?: string;
      adr?: RuleAdrMetadata;
      examples?: RuleExampleFixture[];
    };

export interface RuleSet {
  version: string;
  rules: RuleDefinition[];
}

export interface SourceRef {
  file: string;
  span?: SourceSpan | null;
  label?: string | null;
}

export interface RuleFinding {
  id: string;
  fingerprint: string;
  ruleId: string;
  ruleType: string;
  status: 'new' | 'existing' | 'resolved';
  severity: Severity;
  evidence: EvidenceLevel;
  evidenceNotes: string[];
  origin: RuleOrigin;
  disposition: FindingDisposition;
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

export interface BaselineEntry {
  fingerprint: string;
  ruleId: string;
  ruleType: string;
  from?: string | null;
  to?: string | null;
  cycleMembers: string[];
  note?: string | null;
}

export interface BaselineFile {
  version: string;
  analyzerVersion: string;
  policyFingerprint: string;
  baselineRevision: string;
  generatedAt: string;
  entries: BaselineEntry[];
}

export interface IgnoreEntry {
  id: string;
  ruleId: string;
  from?: string | null;
  to?: string | null;
  reason: string;
  expires?: string | null;
}

export interface IgnoreFile {
  version: string;
  ignores: IgnoreEntry[];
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

export interface PolicyOptions {
  enforce: boolean;
  strictIncomplete: boolean;
  policyRevision: string;
  policyFingerprint: string;
  evalDate: string;
  baseline: BaselineFile | null;
  ignores: IgnoreFile | null;
  proposedPolicyChanges: ProposedPolicyChange[];
  codeownersFile?: string | null;
  codeownersContent?: string | null;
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

export interface CandidateRuleSuggestion {
  id: string;
  rule: RuleDefinition;
  origin: RuleOrigin;
  severity: Severity;
  fromGroup: string;
  toGroup: string;
  observedEdgeCount: number;
  supportingModules: string[];
  assumptions: string[];
  scopeNote: string;
  sourceRefs: SourceRef[];
}

export interface RuleSuggestionsReport {
  schemaVersion: string;
  analyzerVersion: string;
  commitId: string;
  refName: string;
  completeness: string;
  completenessNotes: string[];
  suggestions: CandidateRuleSuggestion[];
  recommendedRulesJson: string;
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
  baselinedFindings: number;
  ignoredFindings: number;
  expiredIgnoredFindings: number;
  blockingNewFindings: number;
  advisoryFindings: number;
  incompleteFindings: number;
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
  rulesEvaluated: RuleDefinition[];
  stats: DiffStats;
  completeness: string;
  completenessNotes: string[];
  policy?: PolicyEvaluationMeta | null;
  ownership?: OwnershipSummary | null;
  blastRadius?: BlastRadiusReport | null;
  sources: Record<string, string>;
}

export interface OpenReport {
  github?: { stars?: number; language?: string };
  schemaVersion: string;
  mode: 'open';
  analyzerVersion: string;
  snapshot: SnapshotGraph;
  sources: Record<string, string>;
}

export type RepoLabReport = OpenReport | DiffReport;
