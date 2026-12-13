use crate::cycles::detect_cycles;
use crate::impact::compute_blast_radius;
use crate::ownership::evaluate_codeowners;
use crate::policy::apply_policy_to_findings;
use crate::rules::evaluate_rules;
use crate::types::{
    CycleDiff, DiffEdge, DiffReport, DiffStats, ENGINE_VERSION, EvidenceLevel, FindingDisposition,
    FindingStatus, GraphEdge, ModuleChange, ModuleNode, PolicyOptions, REPORT_SCHEMA_VERSION,
    RenameMapping, RuleOrigin, RuleSet, Severity, SnapshotGraph,
};
use std::collections::{BTreeMap, BTreeSet};

fn compute_cycle_diffs(
    base: &SnapshotGraph,
    head: &SnapshotGraph,
    base_to_head: &BTreeMap<String, String>,
    head_to_base: &BTreeMap<String, String>,
    added_edge_pairs: &BTreeSet<(String, String)>,
    include_type_only: bool,
) -> Vec<CycleDiff> {
    let base_ids: Vec<String> = base.modules.iter().map(|m| m.id.clone()).collect();
    let head_ids: Vec<String> = head.modules.iter().map(|m| m.id.clone()).collect();
    let base_id_set: BTreeSet<&str> = base_ids.iter().map(String::as_str).collect();

    let base_cycles = detect_cycles(&base_ids, &base.edges, include_type_only, None);
    let head_cycles = detect_cycles(
        &head_ids,
        &head.edges,
        include_type_only,
        Some(added_edge_pairs),
    );

    let base_scc_sets: Vec<BTreeSet<String>> = base_cycles
        .iter()
        .map(|c| c.members.iter().cloned().collect())
        .collect();

    let mut diffs = Vec::new();

    for hc in &head_cycles {
        let mut mapped_h = BTreeSet::new();
        let mut all_in_base = true;
        for m in &hc.members {
            let b_path = head_to_base.get(m).cloned().unwrap_or_else(|| m.clone());
            if !base_id_set.contains(b_path.as_str()) {
                all_in_base = false;
            }
            mapped_h.insert(b_path);
        }

        let containing_base = if all_in_base {
            base_scc_sets.iter().find(|b| mapped_h.is_subset(b))
        } else {
            None
        };

        let classification = if let Some(b_set) = containing_base {
            if mapped_h.len() == b_set.len() {
                "existing".to_string()
            } else {
                "shrunk".to_string()
            }
        } else if base_scc_sets
            .iter()
            .any(|b| !mapped_h.is_disjoint(b))
        {
            "expanded".to_string()
        } else {
            "new".to_string()
        };

        let closing_edge = hc
            .witness_steps
            .iter()
            .find(|s| s.is_new_edge)
            .cloned()
            .or_else(|| hc.witness_steps.first().cloned());

        diffs.push(CycleDiff {
            id: hc.id.clone(),
            classification,
            members: hc.members.clone(),
            is_self_loop: hc.is_self_loop,
            witness_path: hc.witness_path.clone(),
            witness_steps: hc.witness_steps.clone(),
            closing_edge,
        });
    }

    let head_scc_sets_mapped_to_base: Vec<BTreeSet<String>> = head_cycles
        .iter()
        .map(|hc| {
            hc.members
                .iter()
                .map(|m| head_to_base.get(m).cloned().unwrap_or_else(|| m.clone()))
                .collect()
        })
        .collect();

    for bc in &base_cycles {
        let b_set: BTreeSet<String> = bc.members.iter().cloned().collect();
        let still_cyclic = head_scc_sets_mapped_to_base
            .iter()
            .any(|h| !h.is_disjoint(&b_set));
        if !still_cyclic {
            let mapped_members: Vec<String> = bc
                .members
                .iter()
                .map(|m| base_to_head.get(m).cloned().unwrap_or_else(|| m.clone()))
                .collect();
            diffs.push(CycleDiff {
                id: bc.id.clone(),
                classification: "resolved".to_string(),
                members: mapped_members,
                is_self_loop: bc.is_self_loop,
                witness_path: bc.witness_path.clone(),
                witness_steps: bc.witness_steps.clone(),
                closing_edge: None,
            });
        }
    }

    diffs.sort_by(|a, b| a.id.cmp(&b.id).then_with(|| a.classification.cmp(&b.classification)));
    diffs
}

pub fn diff_snapshots(
    base: SnapshotGraph,
    head: SnapshotGraph,
    rule_set: &RuleSet,
    renames: Vec<RenameMapping>,
    ambiguous_renames: Vec<String>,
    sources: BTreeMap<String, String>,
) -> Result<DiffReport, String> {
    diff_snapshots_with_policy(
        base,
        head,
        rule_set,
        renames,
        ambiguous_renames,
        sources,
        None,
    )
}

pub fn diff_snapshots_with_policy(
    base: SnapshotGraph,
    head: SnapshotGraph,
    rule_set: &RuleSet,
    renames: Vec<RenameMapping>,
    ambiguous_renames: Vec<String>,
    sources: BTreeMap<String, String>,
    policy_options: Option<&PolicyOptions>,
) -> Result<DiffReport, String> {
    let mut base_to_head: BTreeMap<String, String> = BTreeMap::new();
    let mut head_to_base: BTreeMap<String, String> = BTreeMap::new();

    for r in &renames {
        if r.status == "verified" {
            base_to_head.insert(r.from_base.clone(), r.to_head.clone());
            head_to_base.insert(r.to_head.clone(), r.from_base.clone());
        }
    }

    let base_edges_map: BTreeMap<(String, String), &GraphEdge> = base
        .edges
        .iter()
        .map(|e| {
            let f = base_to_head.get(&e.from).cloned().unwrap_or_else(|| e.from.clone());
            let t = base_to_head.get(&e.to).cloned().unwrap_or_else(|| e.to.clone());
            ((f, t), e)
        })
        .collect();

    let head_edges_map: BTreeMap<(String, String), &GraphEdge> = head
        .edges
        .iter()
        .map(|e| ((e.from.clone(), e.to.clone()), e))
        .collect();

    let mut added_edges = Vec::new();
    let mut removed_edges = Vec::new();
    let mut unchanged_edges: u32 = 0;
    let mut added_edge_pairs = BTreeSet::new();
    let mut modules_with_edge_changes: BTreeSet<String> = BTreeSet::new();

    for (key, he) in &head_edges_map {
        if !base_edges_map.contains_key(key) {
            added_edge_pairs.insert(key.clone());
            modules_with_edge_changes.insert(he.from.clone());
            modules_with_edge_changes.insert(he.to.clone());
            added_edges.push(DiffEdge {
                id: he.id.clone(),
                from: he.from.clone(),
                to: he.to.clone(),
                change: "added".to_string(),
                kinds: he.kinds.clone(),
                is_type_only: he.is_type_only,
                evidence: he.evidence.clone(),
            });
        } else {
            unchanged_edges += 1;
        }
    }

    for (key, be) in &base_edges_map {
        if !head_edges_map.contains_key(key) {
            modules_with_edge_changes.insert(key.0.clone());
            modules_with_edge_changes.insert(key.1.clone());
            removed_edges.push(DiffEdge {
                id: format!("{}->{}", key.0, key.1),
                from: key.0.clone(),
                to: key.1.clone(),
                change: "removed".to_string(),
                kinds: be.kinds.clone(),
                is_type_only: be.is_type_only,
                evidence: be.evidence.clone(),
            });
        }
    }

    let base_mods: BTreeMap<String, &ModuleNode> = base
        .modules
        .iter()
        .map(|m| {
            let mapped = base_to_head.get(&m.id).cloned().unwrap_or_else(|| m.id.clone());
            (mapped, m)
        })
        .collect();

    let head_mods: BTreeMap<String, &ModuleNode> = head
        .modules
        .iter()
        .map(|m| (m.id.clone(), m))
        .collect();

    let all_mod_keys: BTreeSet<String> = base_mods
        .keys()
        .chain(head_mods.keys())
        .cloned()
        .collect();

    let mut module_changes = Vec::new();
    let mut added_modules: u32 = 0;
    let mut removed_modules: u32 = 0;
    let mut modified_modules: u32 = 0;

    for key in all_mod_keys {
        match (base_mods.get(&key), head_mods.get(&key)) {
            (None, Some(hm)) => {
                added_modules += 1;
                module_changes.push(ModuleChange {
                    id: hm.id.clone(),
                    change: "added".to_string(),
                    content_changed: true,
                    edges_changed: modules_with_edge_changes.contains(&hm.id),
                    base_path: None,
                    head_path: Some(hm.id.clone()),
                });
            }
            (Some(bm), None) => {
                removed_modules += 1;
                module_changes.push(ModuleChange {
                    id: key.clone(),
                    change: "removed".to_string(),
                    content_changed: true,
                    edges_changed: modules_with_edge_changes.contains(&key),
                    base_path: Some(bm.id.clone()),
                    head_path: None,
                });
            }
            (Some(bm), Some(hm)) => {
                let content_changed = bm.content_hash != hm.content_hash;
                let edges_changed = modules_with_edge_changes.contains(&hm.id);
                if content_changed || edges_changed {
                    modified_modules += 1;
                    module_changes.push(ModuleChange {
                        id: hm.id.clone(),
                        change: "modified".to_string(),
                        content_changed,
                        edges_changed,
                        base_path: Some(bm.id.clone()),
                        head_path: Some(hm.id.clone()),
                    });
                }
            }
            (None, None) => {}
        }
    }

    let cycle_diffs_no_types = compute_cycle_diffs(
        &base,
        &head,
        &base_to_head,
        &head_to_base,
        &added_edge_pairs,
        false,
    );
    let cycle_diffs_with_types = compute_cycle_diffs(
        &base,
        &head,
        &base_to_head,
        &head_to_base,
        &added_edge_pairs,
        true,
    );

    let mut findings = evaluate_rules(
        &rule_set.rules,
        &base,
        &head,
        &base_to_head,
        &ambiguous_renames,
        &added_edges,
        &(cycle_diffs_no_types.clone(), cycle_diffs_with_types),
    )?;

    let mut completeness_notes = Vec::new();
    for n in &base.meta.completeness_notes {
        completeness_notes.push(format!("[base] {n}"));
    }
    for n in &head.meta.completeness_notes {
        completeness_notes.push(format!("[head] {n}"));
    }
    if !ambiguous_renames.is_empty() {
        completeness_notes.push(format!(
            "{} ambiguous rename(s) were not auto-mapped: {}",
            ambiguous_renames.len(),
            ambiguous_renames.join(", ")
        ));
    }
    if base.meta.config_fingerprint != head.meta.config_fingerprint {
        completeness_notes.push(
            "TypeScript/project configuration changed between base and head snapshots.".to_string(),
        );
    }

    let completeness = if base.meta.completeness == "complete"
        && head.meta.completeness == "complete"
        && ambiguous_renames.is_empty()
    {
        "complete".to_string()
    } else {
        "partial".to_string()
    };

    let policy_meta = if let Some(opts) = policy_options {
        Some(apply_policy_to_findings(&mut findings, &completeness, opts)?)
    } else {
        None
    };

    let all_module_ids: Vec<String> = {
        let mut set: BTreeSet<String> = base.modules.iter().map(|m| m.id.clone()).collect();
        for m in &head.modules {
            set.insert(m.id.clone());
        }
        set.into_iter().collect()
    };

    let policy_rev = policy_options
        .map(|o| o.policy_revision.as_str())
        .unwrap_or(&base.meta.commit_id);
    let ownership = evaluate_codeowners(
        policy_options.and_then(|o| o.codeowners_file.as_deref()),
        policy_options.and_then(|o| o.codeowners_content.as_deref()),
        policy_rev,
        &all_module_ids,
    );
    let blast_radius = compute_blast_radius(
        &base,
        &head,
        &module_changes,
        &removed_edges,
        &completeness,
        Some(&ownership),
    );

    let new_cycles = cycle_diffs_no_types
        .iter()
        .filter(|c| c.classification == "new" || c.classification == "expanded")
        .count() as u32;
    let existing_cycles = cycle_diffs_no_types
        .iter()
        .filter(|c| c.classification == "existing" || c.classification == "shrunk")
        .count() as u32;
    let resolved_cycles = cycle_diffs_no_types
        .iter()
        .filter(|c| c.classification == "resolved")
        .count() as u32;

    let new_findings = findings
        .iter()
        .filter(|f| f.status == FindingStatus::New)
        .count() as u32;
    let existing_findings = findings
        .iter()
        .filter(|f| f.status == FindingStatus::Existing)
        .count() as u32;
    let resolved_findings = findings
        .iter()
        .filter(|f| f.status == FindingStatus::Resolved)
        .count() as u32;
    let baselined_findings = findings
        .iter()
        .filter(|f| f.disposition == FindingDisposition::Baselined)
        .count() as u32;
    let ignored_findings = findings
        .iter()
        .filter(|f| f.disposition == FindingDisposition::Ignored)
        .count() as u32;
    let expired_ignored_findings = findings
        .iter()
        .filter(|f| f.disposition == FindingDisposition::IgnoredExpired)
        .count() as u32;
    let blocking_new_findings = findings
        .iter()
        .filter(|f| {
            f.origin == RuleOrigin::ApprovedRule
                && f.status == FindingStatus::New
                && f.severity == Severity::Blocking
                && f.evidence == EvidenceLevel::Confirmed
                && f.disposition != FindingDisposition::Ignored
                && f.disposition != FindingDisposition::Baselined
        })
        .count() as u32;
    let advisory_findings = findings
        .iter()
        .filter(|f| f.status != FindingStatus::Resolved && f.severity == Severity::Advisory)
        .count() as u32;
    let incomplete_findings = findings
        .iter()
        .filter(|f| f.status != FindingStatus::Resolved && f.evidence == EvidenceLevel::Incomplete)
        .count() as u32;

    let stats = DiffStats {
        added_modules,
        removed_modules,
        modified_modules,
        added_edges: added_edges.len() as u32,
        removed_edges: removed_edges.len() as u32,
        unchanged_edges,
        new_cycles,
        existing_cycles,
        resolved_cycles,
        new_findings,
        existing_findings,
        resolved_findings,
        baselined_findings,
        ignored_findings,
        expired_ignored_findings,
        blocking_new_findings,
        advisory_findings,
        incomplete_findings,
    };

    Ok(DiffReport {
        schema_version: REPORT_SCHEMA_VERSION.to_string(),
        mode: "diff".to_string(),
        analyzer_version: ENGINE_VERSION.to_string(),
        base,
        head,
        renames,
        ambiguous_renames,
        module_changes,
        added_edges,
        removed_edges,
        cycle_diffs: cycle_diffs_no_types,
        findings,
        rules_evaluated: rule_set.rules.clone(),
        stats,
        completeness,
        completeness_notes,
        policy: policy_meta,
        ownership: Some(ownership),
        blast_radius: Some(blast_radius),
        sources,
    })
}
