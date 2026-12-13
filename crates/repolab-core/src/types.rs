use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const REPORT_SCHEMA_VERSION: &str = "1.0.0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInput {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSpan {
    pub byte_start: u32,
    pub byte_end: u32,
    pub utf16_start: u32,
    pub utf16_end: u32,
    pub start_line: u32,
    pub start_col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationKind {
    Import,
    ImportType,
    ImportSideEffect,
    Reexport,
    ReexportType,
    DynamicImport,
    Require,
    ImportEquals,
    DynamicUnresolvable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedImport {
    pub index: u32,
    pub specifier: Option<String>,
    pub kind: RelationKind,
    pub is_type_only: bool,
    pub symbols: Vec<String>,
    pub span: SourceSpan,
    pub raw_snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedSymbol {
    pub name: String,
    pub kind: String,
    pub is_type_only: bool,
    pub span: SourceSpan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseDiagnostic {
    pub message: String,
    pub severity: String,
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameworkSignal {
    pub framework: String,
    pub kind: String,
    pub route_path: Option<String>,
    pub semantic_level: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntakeProvenance {
    pub intake_kind: String,
    pub content_identity: String,
    pub verified_commit: Option<String>,
    pub repository_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileExtraction {
    pub path: String,
    pub content_hash: String,
    pub language: String,
    pub line_count: u32,
    pub byte_length: u32,
    pub partial_parse: bool,
    pub imports: Vec<ExtractedImport>,
    pub exports: Vec<ExportedSymbol>,
    pub diagnostics: Vec<ParseDiagnostic>,
    #[serde(default)]
    pub frameworks: Vec<FrameworkSignal>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolutionStatus {
    Resolved,
    External,
    Unresolved,
    Dynamic,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedImportInput {
    pub from_file: String,
    pub import_index: u32,
    pub status: ResolutionStatus,
    pub resolved_path: Option<String>,
    pub external_package: Option<String>,
    pub resolution_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedFile {
    pub path: String,
    pub reason: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub commit_id: String,
    pub ref_name: String,
    pub repository_name: String,
    pub origin_url: Option<String>,
    pub config_fingerprint: String,
    pub analyzer_version: String,
    pub completeness: String,
    pub completeness_notes: Vec<String>,
    #[serde(default)]
    pub provenance: Option<IntakeProvenance>,
    #[serde(default)]
    pub frameworks_detected: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleNode {
    pub id: String,
    pub group: String,
    pub language: String,
    pub content_hash: String,
    pub line_count: u32,
    pub partial_parse: bool,
    pub exports: Vec<ExportedSymbol>,
    pub diagnostics: Vec<ParseDiagnostic>,
    #[serde(default)]
    pub frameworks: Vec<FrameworkSignal>,
    pub in_degree: u32,
    pub out_degree: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportEvidence {
    pub specifier: String,
    pub kind: RelationKind,
    pub is_type_only: bool,
    pub symbols: Vec<String>,
    pub source_path: String,
    pub content_hash: String,
    pub span: SourceSpan,
    pub raw_snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub kinds: Vec<RelationKind>,
    pub is_type_only: bool,
    pub resolution_state: ResolutionStatus,
    pub evidence: Vec<ImportEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnresolvedRef {
    pub from: String,
    pub specifier: Option<String>,
    pub kind: RelationKind,
    pub status: ResolutionStatus,
    pub note: Option<String>,
    pub span: SourceSpan,
    pub raw_snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalDep {
    pub package_name: String,
    pub importers: Vec<String>,
    pub reference_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleStep {
    pub from: String,
    pub to: String,
    pub is_new_edge: bool,
    pub span: Option<SourceSpan>,
    pub specifier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleGroup {
    pub id: String,
    pub members: Vec<String>,
    pub is_self_loop: bool,
    pub witness_path: Vec<String>,
    pub witness_steps: Vec<CycleStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotStats {
    pub module_count: u32,
    pub edge_count: u32,
    pub unresolved_count: u32,
    pub dynamic_count: u32,
    pub partial_parse_count: u32,
    pub excluded_count: u32,
    pub external_package_count: u32,
    pub cycle_group_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotGraph {
    pub schema_version: String,
    pub meta: SnapshotMeta,
    pub modules: Vec<ModuleNode>,
    pub edges: Vec<GraphEdge>,
    pub unresolved: Vec<UnresolvedRef>,
    pub externals: Vec<ExternalDep>,
    pub excluded: Vec<ExcludedFile>,
    pub cycles: Vec<CycleGroup>,
    pub stats: SnapshotStats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    #[default]
    Blocking,
    Advisory,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceLevel {
    #[default]
    Confirmed,
    Incomplete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleOrigin {
    #[default]
    ApprovedRule,
    CandidateRule,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FindingDisposition {
    #[default]
    None,
    Baselined,
    Ignored,
    IgnoredExpired,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSet {
    pub version: String,
    pub rules: Vec<RuleDefinition>,
}

impl Default for RuleSet {
    fn default() -> Self {
        Self {
            version: "1".to_string(),
            rules: vec![RuleDefinition::NoNewCycles {
                id: "no-new-cycles".to_string(),
                severity: Severity::Blocking,
                include_type_only: false,
                reason: Some("New dependency cycle introduced.".to_string()),
                description: Some(
                    "Disallow introducing new or expanded circular dependencies across resolved modules."
                        .to_string(),
                ),
            }],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuleDefinition {
    ForbidImport {
        id: String,
        from: Vec<String>,
        to: Vec<String>,
        #[serde(default)]
        severity: Severity,
        #[serde(default, rename = "includeTypeOnly")]
        include_type_only: bool,
        reason: Option<String>,
        description: Option<String>,
    },
    NoNewCycles {
        id: String,
        #[serde(default)]
        severity: Severity,
        #[serde(default, rename = "includeTypeOnly")]
        include_type_only: bool,
        reason: Option<String>,
        description: Option<String>,
    },
}

impl RuleDefinition {
    pub fn id(&self) -> &str {
        match self {
            RuleDefinition::ForbidImport { id, .. } => id,
            RuleDefinition::NoNewCycles { id, .. } => id,
        }
    }

    pub fn severity(&self) -> Severity {
        match self {
            RuleDefinition::ForbidImport { severity, .. } => *severity,
            RuleDefinition::NoNewCycles { severity, .. } => *severity,
        }
    }

    pub fn include_type_only(&self) -> bool {
        match self {
            RuleDefinition::ForbidImport {
                include_type_only, ..
            } => *include_type_only,
            RuleDefinition::NoNewCycles {
                include_type_only, ..
            } => *include_type_only,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FindingStatus {
    New,
    Existing,
    Resolved,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub file: String,
    pub span: Option<SourceSpan>,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleFinding {
    pub id: String,
    pub fingerprint: String,
    pub rule_id: String,
    pub rule_type: String,
    pub status: FindingStatus,
    pub severity: Severity,
    pub evidence: EvidenceLevel,
    pub evidence_notes: Vec<String>,
    pub origin: RuleOrigin,
    pub disposition: FindingDisposition,
    pub matched_ignore_id: Option<String>,
    pub mode: String,
    pub short_why: String,
    pub explanation: String,
    pub edge_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cycle_id: Option<String>,
    pub cycle_witness: Vec<CycleStep>,
    pub source_refs: Vec<SourceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselineEntry {
    pub fingerprint: String,
    pub rule_id: String,
    pub rule_type: String,
    pub from: Option<String>,
    pub to: Option<String>,
    #[serde(default)]
    pub cycle_members: Vec<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselineFile {
    pub version: String,
    pub analyzer_version: String,
    pub policy_fingerprint: String,
    pub baseline_revision: String,
    pub generated_at: String,
    pub entries: Vec<BaselineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreEntry {
    pub id: String,
    pub rule_id: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub reason: String,
    pub expires: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreFile {
    pub version: String,
    pub ignores: Vec<IgnoreEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreEvaluation {
    pub id: String,
    pub rule_id: String,
    pub status: String,
    pub reason: String,
    pub expires: Option<String>,
    pub matched_finding_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposedPolicyChange {
    pub file: String,
    pub change_type: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleOwnership {
    pub module_id: String,
    pub declared_owners: Vec<String>,
    pub matched_pattern: Option<String>,
    pub source_file: Option<String>,
    pub source_line: Option<u32>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnershipSummary {
    pub source_file: Option<String>,
    pub policy_revision: String,
    pub unique_owners: Vec<String>,
    pub coverage_notes: Vec<String>,
    pub modules: BTreeMap<String, ModuleOwnership>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactWitnessStep {
    pub from: String,
    pub to: String,
    pub span: Option<SourceSpan>,
    pub specifier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactEntryPointHit {
    pub entry_point: String,
    pub entry_point_kind: String,
    pub snapshot: String,
    pub distance: u32,
    pub witness_path: Vec<String>,
    pub witness_steps: Vec<ImpactWitnessStep>,
    pub declared_owners: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleBlastRadius {
    pub changed_module: String,
    pub change_kind: String,
    pub snapshot_scopes: Vec<String>,
    pub impacted_entry_points: Vec<ImpactEntryPointHit>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlastRadiusReport {
    pub label: String,
    pub completeness: String,
    pub unresolved_count: u32,
    pub dynamic_count: u32,
    pub max_visited_limit: u32,
    pub max_paths_per_module: u32,
    pub truncated_any: bool,
    pub impacts: Vec<ModuleBlastRadius>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyOptions {
    pub enforce: bool,
    pub strict_incomplete: bool,
    pub policy_revision: String,
    pub policy_fingerprint: String,
    pub eval_date: String,
    pub baseline: Option<BaselineFile>,
    pub ignores: Option<IgnoreFile>,
    #[serde(default)]
    pub proposed_policy_changes: Vec<ProposedPolicyChange>,
    #[serde(default)]
    pub codeowners_file: Option<String>,
    #[serde(default)]
    pub codeowners_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyEvaluationMeta {
    pub policy_revision: String,
    pub policy_fingerprint: String,
    pub enforce: bool,
    pub strict_incomplete: bool,
    pub baseline_status: String,
    pub baseline_revision: Option<String>,
    pub baseline_note: Option<String>,
    pub proposed_policy_changes: Vec<ProposedPolicyChange>,
    pub ignore_evaluations: Vec<IgnoreEvaluation>,
    pub policy_passed: bool,
    pub exit_code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateRuleSuggestion {
    pub id: String,
    pub rule: RuleDefinition,
    pub origin: RuleOrigin,
    pub severity: Severity,
    pub from_group: String,
    pub to_group: String,
    pub observed_edge_count: u32,
    pub supporting_modules: Vec<String>,
    pub assumptions: Vec<String>,
    pub scope_note: String,
    pub source_refs: Vec<SourceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSuggestionsReport {
    pub schema_version: String,
    pub analyzer_version: String,
    pub commit_id: String,
    pub ref_name: String,
    pub completeness: String,
    pub completeness_notes: Vec<String>,
    pub suggestions: Vec<CandidateRuleSuggestion>,
    pub recommended_rules_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameMapping {
    pub from_base: String,
    pub to_head: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub change: String,
    pub kinds: Vec<RelationKind>,
    pub is_type_only: bool,
    pub evidence: Vec<ImportEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleChange {
    pub id: String,
    pub change: String,
    pub content_changed: bool,
    pub edges_changed: bool,
    pub base_path: Option<String>,
    pub head_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleDiff {
    pub id: String,
    pub classification: String,
    pub members: Vec<String>,
    pub is_self_loop: bool,
    pub witness_path: Vec<String>,
    pub witness_steps: Vec<CycleStep>,
    pub closing_edge: Option<CycleStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStats {
    pub added_modules: u32,
    pub removed_modules: u32,
    pub modified_modules: u32,
    pub added_edges: u32,
    pub removed_edges: u32,
    pub unchanged_edges: u32,
    pub new_cycles: u32,
    pub existing_cycles: u32,
    pub resolved_cycles: u32,
    pub new_findings: u32,
    pub existing_findings: u32,
    pub resolved_findings: u32,
    pub baselined_findings: u32,
    pub ignored_findings: u32,
    pub expired_ignored_findings: u32,
    pub blocking_new_findings: u32,
    pub advisory_findings: u32,
    pub incomplete_findings: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffReport {
    pub schema_version: String,
    pub mode: String,
    pub analyzer_version: String,
    pub base: SnapshotGraph,
    pub head: SnapshotGraph,
    pub renames: Vec<RenameMapping>,
    pub ambiguous_renames: Vec<String>,
    pub module_changes: Vec<ModuleChange>,
    pub added_edges: Vec<DiffEdge>,
    pub removed_edges: Vec<DiffEdge>,
    pub cycle_diffs: Vec<CycleDiff>,
    pub findings: Vec<RuleFinding>,
    pub rules_evaluated: Vec<RuleDefinition>,
    pub stats: DiffStats,
    pub completeness: String,
    pub completeness_notes: Vec<String>,
    pub policy: Option<PolicyEvaluationMeta>,
    pub ownership: Option<OwnershipSummary>,
    pub blast_radius: Option<BlastRadiusReport>,
    pub sources: BTreeMap<String, String>,
}
