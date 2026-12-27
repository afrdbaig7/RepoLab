use napi::bindgen_prelude::*;
use napi_derive::napi;
use repolab_core::{
    build_snapshot_graph, diff_snapshots, diff_snapshots_with_policy, extract_files,
    generate_baseline_file, suggest_candidate_rules, ENGINE_VERSION, ExcludedFile, FileExtraction,
    FileInput, PolicyOptions, RenameMapping, ResolvedImportInput, RuleSet, SnapshotGraph,
    SnapshotMeta,
};
use std::collections::BTreeMap;

#[napi]
pub fn evaluate_blackout_json(snapshot_json: String, request_json: String) -> Result<String> {
    let snapshot: SnapshotGraph = serde_json::from_str(&snapshot_json)
        .map_err(|e| Error::from_reason(format!("Invalid snapshot: {e}")))?;
    let request = serde_json::from_str(&request_json)
        .map_err(|e| Error::from_reason(format!("Invalid blackout request: {e}")))?;
    let result = repolab_core::blackout::evaluate_blackout(&snapshot, request)
        .map_err(Error::from_reason)?;
    serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
}

#[napi]
pub fn evaluate_work_radar_json(snapshot_json: String, request_json: String) -> Result<String> {
    let snapshot: SnapshotGraph = serde_json::from_str(&snapshot_json)
        .map_err(|e| Error::from_reason(format!("Invalid snapshot: {e}")))?;
    let request = serde_json::from_str(&request_json)
        .map_err(|e| Error::from_reason(format!("Invalid task board: {e}")))?;
    let result = repolab_core::work_radar::evaluate_work_radar(&snapshot, request)
        .map_err(Error::from_reason)?;
    serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
}

#[napi]
pub fn evaluate_change_lab_json(snapshot_json: String, request_json: String) -> Result<String> {
    let snapshot: SnapshotGraph = serde_json::from_str(&snapshot_json)
        .map_err(|e| Error::from_reason(format!("Invalid snapshot: {e}")))?;
    let request = serde_json::from_str(&request_json)
        .map_err(|e| Error::from_reason(format!("Invalid change plan: {e}")))?;
    let result = repolab_core::change_lab::evaluate_change_lab(&snapshot, request)
        .map_err(Error::from_reason)?;
    serde_json::to_string(&result).map_err(|e| Error::from_reason(e.to_string()))
}

#[napi(object)]
pub struct JsFileInput {
    pub path: String,
    pub content: String,
}

#[napi(object)]
pub struct JsSourceSpan {
    pub byte_start: u32,
    pub byte_end: u32,
    pub utf16_start: u32,
    pub utf16_end: u32,
    pub start_line: u32,
    pub start_col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

#[napi(object)]
pub struct JsExtractedImport {
    pub index: u32,
    pub specifier: Option<String>,
    pub kind: String,
    pub is_type_only: bool,
    pub symbols: Vec<String>,
    pub span: JsSourceSpan,
    pub raw_snippet: String,
}

#[napi(object)]
pub struct JsExportedSymbol {
    pub name: String,
    pub kind: String,
    pub is_type_only: bool,
    pub span: JsSourceSpan,
}

#[napi(object)]
pub struct JsParseDiagnostic {
    pub message: String,
    pub severity: String,
    pub span: Option<JsSourceSpan>,
}

#[napi(object)]
pub struct JsFrameworkSignal {
    pub framework: String,
    pub kind: String,
    pub route_path: Option<String>,
    pub semantic_level: String,
    pub note: String,
}

#[napi(object)]
pub struct JsFileExtraction {
    pub path: String,
    pub content_hash: String,
    pub language: String,
    pub line_count: u32,
    pub byte_length: u32,
    pub partial_parse: bool,
    pub imports: Vec<JsExtractedImport>,
    pub exports: Vec<JsExportedSymbol>,
    pub diagnostics: Vec<JsParseDiagnostic>,
    pub frameworks: Vec<JsFrameworkSignal>,
}

fn to_js_span(s: repolab_core::SourceSpan) -> JsSourceSpan {
    JsSourceSpan {
        byte_start: s.byte_start,
        byte_end: s.byte_end,
        utf16_start: s.utf16_start,
        utf16_end: s.utf16_end,
        start_line: s.start_line,
        start_col: s.start_col,
        end_line: s.end_line,
        end_col: s.end_col,
    }
}

fn from_js_span(s: &JsSourceSpan) -> repolab_core::SourceSpan {
    repolab_core::SourceSpan {
        byte_start: s.byte_start,
        byte_end: s.byte_end,
        utf16_start: s.utf16_start,
        utf16_end: s.utf16_end,
        start_line: s.start_line,
        start_col: s.start_col,
        end_line: s.end_line,
        end_col: s.end_col,
    }
}

fn kind_to_str(kind: repolab_core::RelationKind) -> &'static str {
    match kind {
        repolab_core::RelationKind::Import => "import",
        repolab_core::RelationKind::ImportType => "import_type",
        repolab_core::RelationKind::ImportSideEffect => "import_side_effect",
        repolab_core::RelationKind::Reexport => "reexport",
        repolab_core::RelationKind::ReexportType => "reexport_type",
        repolab_core::RelationKind::DynamicImport => "dynamic_import",
        repolab_core::RelationKind::Require => "require",
        repolab_core::RelationKind::ImportEquals => "import_equals",
        repolab_core::RelationKind::DynamicUnresolvable => "dynamic_unresolvable",
    }
}

fn str_to_kind(s: &str) -> Result<repolab_core::RelationKind> {
    match s {
        "import" => Ok(repolab_core::RelationKind::Import),
        "import_type" => Ok(repolab_core::RelationKind::ImportType),
        "import_side_effect" => Ok(repolab_core::RelationKind::ImportSideEffect),
        "reexport" => Ok(repolab_core::RelationKind::Reexport),
        "reexport_type" => Ok(repolab_core::RelationKind::ReexportType),
        "dynamic_import" => Ok(repolab_core::RelationKind::DynamicImport),
        "require" => Ok(repolab_core::RelationKind::Require),
        "import_equals" => Ok(repolab_core::RelationKind::ImportEquals),
        "dynamic_unresolvable" => Ok(repolab_core::RelationKind::DynamicUnresolvable),
        other => Err(Error::from_reason(format!("Unknown relation kind: {other}"))),
    }
}

fn to_core_extractions(files: &[JsFileExtraction]) -> Result<Vec<FileExtraction>> {
    let mut out = Vec::with_capacity(files.len());
    for f in files {
        let mut imports = Vec::with_capacity(f.imports.len());
        for imp in &f.imports {
            imports.push(repolab_core::ExtractedImport {
                index: imp.index,
                specifier: imp.specifier.clone(),
                kind: str_to_kind(&imp.kind)?,
                is_type_only: imp.is_type_only,
                symbols: imp.symbols.clone(),
                span: from_js_span(&imp.span),
                raw_snippet: imp.raw_snippet.clone(),
            });
        }
        let exports = f
            .exports
            .iter()
            .map(|e| repolab_core::ExportedSymbol {
                name: e.name.clone(),
                kind: e.kind.clone(),
                is_type_only: e.is_type_only,
                span: from_js_span(&e.span),
            })
            .collect();
        let diagnostics = f
            .diagnostics
            .iter()
            .map(|d| repolab_core::ParseDiagnostic {
                message: d.message.clone(),
                severity: d.severity.clone(),
                span: d.span.as_ref().map(from_js_span),
            })
            .collect();
        let frameworks = f
            .frameworks
            .iter()
            .map(|fw| repolab_core::FrameworkSignal {
                framework: fw.framework.clone(),
                kind: fw.kind.clone(),
                route_path: fw.route_path.clone(),
                semantic_level: fw.semantic_level.clone(),
                note: fw.note.clone(),
            })
            .collect();
        out.push(FileExtraction {
            path: f.path.clone(),
            content_hash: f.content_hash.clone(),
            language: f.language.clone(),
            line_count: f.line_count,
            byte_length: f.byte_length,
            partial_parse: f.partial_parse,
            imports,
            exports,
            diagnostics,
            frameworks,
        });
    }
    Ok(out)
}

#[napi]
pub fn engine_version() -> String {
    ENGINE_VERSION.to_string()
}

#[napi]
pub fn extract_imports(files: Vec<JsFileInput>) -> Vec<JsFileExtraction> {
    let core_inputs: Vec<FileInput> = files
        .into_iter()
        .map(|f| FileInput {
            path: f.path,
            content: f.content,
        })
        .collect();

    extract_files(&core_inputs)
        .into_iter()
        .map(|fe| JsFileExtraction {
            path: fe.path,
            content_hash: fe.content_hash,
            language: fe.language,
            line_count: fe.line_count,
            byte_length: fe.byte_length,
            partial_parse: fe.partial_parse,
            imports: fe
                .imports
                .into_iter()
                .map(|imp| JsExtractedImport {
                    index: imp.index,
                    specifier: imp.specifier,
                    kind: kind_to_str(imp.kind).to_string(),
                    is_type_only: imp.is_type_only,
                    symbols: imp.symbols,
                    span: to_js_span(imp.span),
                    raw_snippet: imp.raw_snippet,
                })
                .collect(),
            exports: fe
                .exports
                .into_iter()
                .map(|e| JsExportedSymbol {
                    name: e.name,
                    kind: e.kind,
                    is_type_only: e.is_type_only,
                    span: to_js_span(e.span),
                })
                .collect(),
            diagnostics: fe
                .diagnostics
                .into_iter()
                .map(|d| JsParseDiagnostic {
                    message: d.message,
                    severity: d.severity,
                    span: d.span.map(to_js_span),
                })
                .collect(),
            frameworks: fe
                .frameworks
                .into_iter()
                .map(|fw| JsFrameworkSignal {
                    framework: fw.framework,
                    kind: fw.kind,
                    route_path: fw.route_path,
                    semantic_level: fw.semantic_level,
                    note: fw.note,
                })
                .collect(),
        })
        .collect()
}

#[napi]
pub fn build_snapshot_graph_json(
    meta_json: String,
    extractions: Vec<JsFileExtraction>,
    resolutions_json: String,
    excluded_json: String,
) -> Result<String> {
    let meta: SnapshotMeta = serde_json::from_str(&meta_json)
        .map_err(|e| Error::from_reason(format!("Invalid meta_json: {e}")))?;
    let core_extractions = to_core_extractions(&extractions)?;
    let resolutions: Vec<ResolvedImportInput> = serde_json::from_str(&resolutions_json)
        .map_err(|e| Error::from_reason(format!("Invalid resolutions_json: {e}")))?;
    let excluded: Vec<ExcludedFile> = serde_json::from_str(&excluded_json)
        .map_err(|e| Error::from_reason(format!("Invalid excluded_json: {e}")))?;

    let graph = build_snapshot_graph(meta, &core_extractions, &resolutions, &excluded);
    serde_json::to_string(&graph)
        .map_err(|e| Error::from_reason(format!("Failed to serialize snapshot graph: {e}")))
}

#[napi]
pub fn diff_snapshots_json(
    base_graph_json: String,
    head_graph_json: String,
    rules_json: String,
    renames_json: String,
    ambiguous_renames_json: String,
    sources_json: String,
) -> Result<String> {
    let base: SnapshotGraph = serde_json::from_str(&base_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid base_graph_json: {e}")))?;
    let head: SnapshotGraph = serde_json::from_str(&head_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid head_graph_json: {e}")))?;
    let rule_set: RuleSet = if rules_json.trim().is_empty() {
        RuleSet::default()
    } else {
        serde_json::from_str(&rules_json)
            .map_err(|e| Error::from_reason(format!("Invalid rules_json: {e}")))?
    };
    let renames: Vec<RenameMapping> = serde_json::from_str(&renames_json)
        .map_err(|e| Error::from_reason(format!("Invalid renames_json: {e}")))?;
    let ambiguous_renames: Vec<String> = serde_json::from_str(&ambiguous_renames_json)
        .map_err(|e| Error::from_reason(format!("Invalid ambiguous_renames_json: {e}")))?;
    let sources: BTreeMap<String, String> = serde_json::from_str(&sources_json)
        .map_err(|e| Error::from_reason(format!("Invalid sources_json: {e}")))?;

    let report = diff_snapshots(
        base,
        head,
        &rule_set,
        renames,
        ambiguous_renames,
        sources,
    )
    .map_err(Error::from_reason)?;

    serde_json::to_string(&report)
        .map_err(|e| Error::from_reason(format!("Failed to serialize diff report: {e}")))
}

#[napi]
pub fn diff_snapshots_with_policy_json(
    base_graph_json: String,
    head_graph_json: String,
    rules_json: String,
    renames_json: String,
    ambiguous_renames_json: String,
    sources_json: String,
    policy_options_json: String,
) -> Result<String> {
    let base: SnapshotGraph = serde_json::from_str(&base_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid base_graph_json: {e}")))?;
    let head: SnapshotGraph = serde_json::from_str(&head_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid head_graph_json: {e}")))?;
    let rule_set: RuleSet = if rules_json.trim().is_empty() {
        RuleSet::default()
    } else {
        serde_json::from_str(&rules_json)
            .map_err(|e| Error::from_reason(format!("Invalid rules_json: {e}")))?
    };
    let renames: Vec<RenameMapping> = serde_json::from_str(&renames_json)
        .map_err(|e| Error::from_reason(format!("Invalid renames_json: {e}")))?;
    let ambiguous_renames: Vec<String> = serde_json::from_str(&ambiguous_renames_json)
        .map_err(|e| Error::from_reason(format!("Invalid ambiguous_renames_json: {e}")))?;
    let sources: BTreeMap<String, String> = serde_json::from_str(&sources_json)
        .map_err(|e| Error::from_reason(format!("Invalid sources_json: {e}")))?;
    let policy_opts: PolicyOptions = serde_json::from_str(&policy_options_json)
        .map_err(|e| Error::from_reason(format!("Invalid policy_options_json: {e}")))?;

    let report = diff_snapshots_with_policy(
        base,
        head,
        &rule_set,
        renames,
        ambiguous_renames,
        sources,
        Some(&policy_opts),
    )
    .map_err(Error::from_reason)?;

    serde_json::to_string(&report)
        .map_err(|e| Error::from_reason(format!("Failed to serialize diff report: {e}")))
}

#[napi]
pub fn generate_baseline_json(
    snapshot_graph_json: String,
    rules_json: String,
    policy_fingerprint: String,
    generated_at: String,
) -> Result<String> {
    let graph: SnapshotGraph = serde_json::from_str(&snapshot_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid snapshot_graph_json: {e}")))?;
    let rule_set: RuleSet = if rules_json.trim().is_empty() {
        RuleSet::default()
    } else {
        serde_json::from_str(&rules_json)
            .map_err(|e| Error::from_reason(format!("Invalid rules_json: {e}")))?
    };

    let baseline = generate_baseline_file(&graph, &rule_set, &policy_fingerprint, &generated_at)
        .map_err(Error::from_reason)?;

    serde_json::to_string_pretty(&baseline)
        .map_err(|e| Error::from_reason(format!("Failed to serialize baseline: {e}")))
}

#[napi]
pub fn suggest_candidate_rules_json(
    snapshot_graph_json: String,
    existing_rules_json: String,
) -> Result<String> {
    let graph: SnapshotGraph = serde_json::from_str(&snapshot_graph_json)
        .map_err(|e| Error::from_reason(format!("Invalid snapshot_graph_json: {e}")))?;
    let existing_rules: Option<RuleSet> = if existing_rules_json.trim().is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&existing_rules_json)
                .map_err(|e| Error::from_reason(format!("Invalid existing_rules_json: {e}")))?,
        )
    };

    let suggestions = suggest_candidate_rules(&graph, existing_rules.as_ref());
    serde_json::to_string_pretty(&suggestions)
        .map_err(|e| Error::from_reason(format!("Failed to serialize rule suggestions: {e}")))
}
