use crate::cycles::detect_cycles;
use crate::framework::summarize_frameworks;
use crate::types::{
    ExcludedFile, ExternalDep, FileExtraction, GraphEdge, ImportEvidence, ModuleNode,
    REPORT_SCHEMA_VERSION, RelationKind, ResolutionStatus, ResolvedImportInput, SnapshotGraph,
    SnapshotMeta, SnapshotStats, UnresolvedRef,
};
use std::collections::{BTreeMap, BTreeSet};

pub fn normalize_repo_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    replaced.trim_start_matches("./").to_string()
}

pub fn derive_module_group(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() <= 1 {
        return "(root)".to_string();
    }
    if (parts[0] == "packages" || parts[0] == "apps" || parts[0] == "crates") && parts.len() >= 3 {
        if parts.len() >= 4 && parts[2] == "src" {
            return format!("{}/{}/{}", parts[0], parts[1], parts[3]);
        }
        return format!("{}/{}", parts[0], parts[1]);
    }
    if parts[0] == "src" && parts.len() >= 3 {
        return format!("{}/{}", parts[0], parts[1]);
    }
    parts[0].to_string()
}

pub fn build_snapshot_graph(
    mut meta: SnapshotMeta,
    extractions: &[FileExtraction],
    resolutions: &[ResolvedImportInput],
    excluded: &[ExcludedFile],
) -> SnapshotGraph {
    let mut resolution_map: BTreeMap<(String, u32), &ResolvedImportInput> = BTreeMap::new();
    for res in resolutions {
        resolution_map.insert((normalize_repo_path(&res.from_file), res.import_index), res);
    }

    let mut file_map: BTreeMap<String, &FileExtraction> = BTreeMap::new();
    for ext in extractions {
        file_map.insert(normalize_repo_path(&ext.path), ext);
    }

    let mut edge_groups: BTreeMap<(String, String), Vec<ImportEvidence>> = BTreeMap::new();
    let mut unresolved: Vec<UnresolvedRef> = Vec::new();
    let mut external_map: BTreeMap<String, (BTreeSet<String>, u32)> = BTreeMap::new();
    let mut partial_parse_count: u32 = 0;

    for (from_path, ext) in &file_map {
        if ext.partial_parse {
            partial_parse_count += 1;
        }

        for imp in &ext.imports {
            let res_opt = resolution_map.get(&(from_path.clone(), imp.index)).copied();

            match imp.kind {
                RelationKind::DynamicUnresolvable => {
                    unresolved.push(UnresolvedRef {
                        from: from_path.clone(),
                        specifier: imp.specifier.clone(),
                        kind: imp.kind,
                        status: ResolutionStatus::Dynamic,
                        note: Some(
                            "Dynamic import/require with non-static expression cannot be statically resolved."
                                .to_string(),
                        ),
                        span: imp.span,
                        raw_snippet: imp.raw_snippet.clone(),
                    });
                    continue;
                }
                _ => {}
            }

            let Some(res) = res_opt else {
                unresolved.push(UnresolvedRef {
                    from: from_path.clone(),
                    specifier: imp.specifier.clone(),
                    kind: imp.kind,
                    status: ResolutionStatus::Unresolved,
                    note: Some("No module resolution result provided.".to_string()),
                    span: imp.span,
                    raw_snippet: imp.raw_snippet.clone(),
                });
                continue;
            };

            match res.status {
                ResolutionStatus::Resolved => {
                    if let Some(target) = &res.resolved_path {
                        let norm_target = normalize_repo_path(target);
                        if file_map.contains_key(&norm_target) {
                            let ev = ImportEvidence {
                                specifier: imp.specifier.clone().unwrap_or_default(),
                                kind: imp.kind,
                                is_type_only: imp.is_type_only,
                                symbols: imp.symbols.clone(),
                                source_path: from_path.clone(),
                                content_hash: ext.content_hash.clone(),
                                span: imp.span,
                                raw_snippet: imp.raw_snippet.clone(),
                            };
                            edge_groups
                                .entry((from_path.clone(), norm_target))
                                .or_default()
                                .push(ev);
                        } else {
                            unresolved.push(UnresolvedRef {
                                from: from_path.clone(),
                                specifier: imp.specifier.clone(),
                                kind: imp.kind,
                                status: ResolutionStatus::Unresolved,
                                note: Some(format!(
                                    "Resolved target '{}' is not an analyzed internal module in this snapshot.",
                                    norm_target
                                )),
                                span: imp.span,
                                raw_snippet: imp.raw_snippet.clone(),
                            });
                        }
                    } else {
                        unresolved.push(UnresolvedRef {
                            from: from_path.clone(),
                            specifier: imp.specifier.clone(),
                            kind: imp.kind,
                            status: ResolutionStatus::Unresolved,
                            note: res.resolution_note.clone(),
                            span: imp.span,
                            raw_snippet: imp.raw_snippet.clone(),
                        });
                    }
                }
                ResolutionStatus::External => {
                    let pkg = res
                        .external_package
                        .clone()
                        .or_else(|| imp.specifier.clone())
                        .unwrap_or_else(|| "unknown".to_string());
                    let entry = external_map
                        .entry(pkg)
                        .or_insert_with(|| (BTreeSet::new(), 0));
                    entry.0.insert(from_path.clone());
                    entry.1 += 1;
                }
                ResolutionStatus::Unresolved
                | ResolutionStatus::Dynamic
                | ResolutionStatus::Unsupported => {
                    unresolved.push(UnresolvedRef {
                        from: from_path.clone(),
                        specifier: imp.specifier.clone(),
                        kind: imp.kind,
                        status: res.status,
                        note: res.resolution_note.clone(),
                        span: imp.span,
                        raw_snippet: imp.raw_snippet.clone(),
                    });
                }
            }
        }
    }

    let mut in_degrees: BTreeMap<String, u32> = BTreeMap::new();
    let mut out_degrees: BTreeMap<String, u32> = BTreeMap::new();
    let mut edges: Vec<GraphEdge> = Vec::with_capacity(edge_groups.len());

    for ((from, to), mut evidence) in edge_groups {
        evidence.sort_by(|a, b| {
            a.span
                .byte_start
                .cmp(&b.span.byte_start)
                .then_with(|| a.specifier.cmp(&b.specifier))
        });

        let mut kind_set: BTreeSet<RelationKind> = BTreeSet::new();
        for ev in &evidence {
            kind_set.insert(ev.kind);
        }
        let kinds: Vec<RelationKind> = kind_set.into_iter().collect();
        let is_type_only = evidence.iter().all(|e| e.is_type_only);

        *out_degrees.entry(from.clone()).or_insert(0) += 1;
        *in_degrees.entry(to.clone()).or_insert(0) += 1;

        edges.push(GraphEdge {
            id: format!("{from}->{to}"),
            from,
            to,
            kinds,
            is_type_only,
            resolution_state: ResolutionStatus::Resolved,
            evidence,
        });
    }

    let mut modules: Vec<ModuleNode> = Vec::with_capacity(file_map.len());
    let mut module_ids: Vec<String> = Vec::with_capacity(file_map.len());

    for (path, ext) in &file_map {
        module_ids.push(path.clone());
        modules.push(ModuleNode {
            id: path.clone(),
            group: derive_module_group(path),
            language: ext.language.clone(),
            content_hash: ext.content_hash.clone(),
            line_count: ext.line_count,
            partial_parse: ext.partial_parse,
            exports: ext.exports.clone(),
            diagnostics: ext.diagnostics.clone(),
            frameworks: ext.frameworks.clone(),
            in_degree: *in_degrees.get(path).unwrap_or(&0),
            out_degree: *out_degrees.get(path).unwrap_or(&0),
        });
    }

    unresolved.sort_by(|a, b| {
        a.from
            .cmp(&b.from)
            .then_with(|| a.span.byte_start.cmp(&b.span.byte_start))
    });

    let externals: Vec<ExternalDep> = external_map
        .into_iter()
        .map(|(package_name, (importers, reference_count))| ExternalDep {
            package_name,
            importers: importers.into_iter().collect(),
            reference_count,
        })
        .collect();

    let mut sorted_excluded = excluded.to_vec();
    sorted_excluded.sort_by(|a, b| a.path.cmp(&b.path));

    let cycles = detect_cycles(&module_ids, &edges, false, None);

    let dynamic_count = unresolved
        .iter()
        .filter(|u| u.status == ResolutionStatus::Dynamic)
        .count() as u32;
    let unresolved_only_count = unresolved
        .iter()
        .filter(|u| u.status == ResolutionStatus::Unresolved)
        .count() as u32;

    let mut notes = meta.completeness_notes.clone();
    if unresolved_only_count > 0 {
        notes.push(format!(
            "{unresolved_only_count} unresolved internal or alias import(s) could not be linked."
        ));
    }
    if dynamic_count > 0 {
        notes.push(format!(
            "{dynamic_count} dynamic import/require expression(s) cannot be statically resolved."
        ));
    }
    if partial_parse_count > 0 {
        notes.push(format!(
            "{partial_parse_count} file(s) had syntax diagnostics or partial parses."
        ));
    }

    let is_partial =
        unresolved_only_count > 0 || dynamic_count > 0 || partial_parse_count > 0;
    meta.completeness = if is_partial {
        "partial".to_string()
    } else {
        "complete".to_string()
    };
    meta.completeness_notes = notes;
    meta.frameworks_detected = summarize_frameworks(&modules);

    let stats = SnapshotStats {
        module_count: modules.len() as u32,
        edge_count: edges.len() as u32,
        unresolved_count: unresolved_only_count,
        dynamic_count,
        partial_parse_count,
        excluded_count: sorted_excluded.len() as u32,
        external_package_count: externals.len() as u32,
        cycle_group_count: cycles.len() as u32,
    };

    SnapshotGraph {
        schema_version: REPORT_SCHEMA_VERSION.to_string(),
        meta,
        modules,
        edges,
        unresolved,
        externals,
        excluded: sorted_excluded,
        cycles,
        stats,
    }
}
