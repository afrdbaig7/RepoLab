use crate::extract::sha256_hex;
use crate::types::{
    CycleDiff, CycleStep, DiffEdge, EvidenceLevel, FindingDisposition, FindingStatus, GraphEdge,
    RuleDefinition, RuleFinding, RuleOrigin, Severity, SnapshotGraph, SourceRef,
};
use globset::{Glob, GlobSet, GlobSetBuilder};
use std::collections::{BTreeMap, BTreeSet};

pub fn build_glob_set(patterns: &[String]) -> Result<GlobSet, String> {
    let mut builder = GlobSetBuilder::new();
    for pat in patterns {
        let glob = Glob::new(pat).map_err(|e| format!("Invalid glob pattern '{pat}': {e}"))?;
        builder.add(glob);
    }
    builder
        .build()
        .map_err(|e| format!("Failed to compile glob set: {e}"))
}

pub fn compute_forbid_import_fingerprint(rule_id: &str, from: &str, to: &str) -> String {
    let payload = format!("forbid_import\0{rule_id}\0{from}\0{to}");
    sha256_hex(payload.as_bytes())
}

pub fn compute_cycle_fingerprint(rule_id: &str, members: &[String]) -> String {
    let mut sorted = members.to_vec();
    sorted.sort();
    sorted.dedup();
    let payload = format!("no_new_cycles\0{rule_id}\0{}", sorted.join("|"));
    sha256_hex(payload.as_bytes())
}

fn short_label(path: &str, all_paths: &[String]) -> String {
    let base = path.rsplit('/').next().unwrap_or(path);
    let count = all_paths
        .iter()
        .filter(|p| p.rsplit('/').next().unwrap_or(p) == base)
        .count();
    if count <= 1 {
        base.to_string()
    } else {
        path.to_string()
    }
}

fn assess_edge_evidence(
    edge: &GraphEdge,
    base: &SnapshotGraph,
    head: &SnapshotGraph,
    status: FindingStatus,
    ambiguous_renames: &[String],
) -> (EvidenceLevel, Vec<String>) {
    let snap = if status == FindingStatus::Resolved {
        base
    } else {
        head
    };
    let mut notes = Vec::new();
    for path in [&edge.from, &edge.to] {
        if let Some(m) = snap.modules.iter().find(|m| &m.id == path) {
            if m.partial_parse {
                notes.push(format!(
                    "Module '{}' had syntax diagnostics/partial parse in {} snapshot.",
                    m.id, snap.meta.ref_name
                ));
            }
        }
        if ambiguous_renames.iter().any(|r| r.contains(path.as_str())) {
            notes.push(format!(
                "Ambiguous rename involving '{}' prevents full historical attribution.",
                path
            ));
        }
    }
    if notes.is_empty() {
        (EvidenceLevel::Confirmed, notes)
    } else {
        (EvidenceLevel::Incomplete, notes)
    }
}

fn assess_cycle_evidence(
    cd: &CycleDiff,
    head: &SnapshotGraph,
    ambiguous_renames: &[String],
) -> (EvidenceLevel, Vec<String>) {
    let mut notes = Vec::new();
    for member in &cd.members {
        if let Some(m) = head.modules.iter().find(|m| &m.id == member) {
            if m.partial_parse {
                notes.push(format!(
                    "Cycle member '{}' had syntax diagnostics/partial parse.",
                    m.id
                ));
            }
        }
        if ambiguous_renames.iter().any(|r| r.contains(member.as_str())) {
            notes.push(format!(
                "Ambiguous rename involving cycle member '{}' prevents full cycle lineage confirmation.",
                member
            ));
        }
    }
    if notes.is_empty() {
        (EvidenceLevel::Confirmed, notes)
    } else {
        (EvidenceLevel::Incomplete, notes)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn evaluate_forbid_import(
    id: &str,
    from_patterns: &[String],
    to_patterns: &[String],
    severity: Severity,
    include_type_only: bool,
    reason: Option<&str>,
    description: Option<&str>,
    base: &SnapshotGraph,
    head: &SnapshotGraph,
    base_to_head_renames: &BTreeMap<String, String>,
    ambiguous_renames: &[String],
) -> Result<Vec<RuleFinding>, String> {
    let from_set = build_glob_set(from_patterns)?;
    let to_set = build_glob_set(to_patterns)?;

    let mut head_matches: BTreeMap<(String, String), &GraphEdge> = BTreeMap::new();
    for edge in &head.edges {
        if !include_type_only && edge.is_type_only {
            continue;
        }
        if from_set.is_match(&edge.from) && to_set.is_match(&edge.to) {
            head_matches.insert((edge.from.clone(), edge.to.clone()), edge);
        }
    }

    let mut base_matches: BTreeMap<(String, String), &GraphEdge> = BTreeMap::new();
    for edge in &base.edges {
        if !include_type_only && edge.is_type_only {
            continue;
        }
        if from_set.is_match(&edge.from) && to_set.is_match(&edge.to) {
            let mapped_from = base_to_head_renames
                .get(&edge.from)
                .cloned()
                .unwrap_or_else(|| edge.from.clone());
            let mapped_to = base_to_head_renames
                .get(&edge.to)
                .cloned()
                .unwrap_or_else(|| edge.to.clone());
            base_matches.insert((mapped_from, mapped_to), edge);
        }
    }

    let mut findings = Vec::new();
    let all_keys: BTreeSet<(String, String)> = head_matches
        .keys()
        .chain(base_matches.keys())
        .cloned()
        .collect();

    for key in all_keys {
        let in_head = head_matches.get(&key).copied();
        let in_base = base_matches.get(&key).copied();

        let (status, edge) = match (in_base, in_head) {
            (None, Some(e)) => (FindingStatus::New, e),
            (Some(_), Some(e)) => (FindingStatus::Existing, e),
            (Some(e), None) => (FindingStatus::Resolved, e),
            (None, None) => continue,
        };

        let first_ev = edge.evidence.first();
        let line_suffix = first_ev
            .map(|ev| format!(" ({}:{})", ev.source_path, ev.span.start_line))
            .unwrap_or_default();

        let short_why = match reason {
            Some(r) if !r.trim().is_empty() => r.trim().to_string(),
            _ => format!("{} imports {} directly.", edge.from, edge.to),
        };

        let detail = description
            .map(|d| format!(" {d}"))
            .unwrap_or_default();

        let explanation = format!(
            "[{id}] {short_why} Edge {} -> {}{line_suffix}.{detail}",
            edge.from, edge.to
        );

        let source_refs: Vec<SourceRef> = edge
            .evidence
            .iter()
            .map(|ev| SourceRef {
                file: ev.source_path.clone(),
                span: Some(ev.span),
                label: Some(ev.raw_snippet.clone()),
            })
            .collect();

        let (evidence, evidence_notes) =
            assess_edge_evidence(edge, base, head, status, ambiguous_renames);
        let fingerprint = compute_forbid_import_fingerprint(id, &key.0, &key.1);

        findings.push(RuleFinding {
            id: format!("finding:{id}:{}->{}", key.0, key.1),
            fingerprint,
            rule_id: id.to_string(),
            rule_type: "forbid_import".to_string(),
            status,
            severity,
            evidence,
            evidence_notes,
            origin: RuleOrigin::ApprovedRule,
            disposition: FindingDisposition::None,
            matched_ignore_id: None,
            mode: "evaluated".to_string(),
            short_why,
            explanation,
            edge_id: Some(edge.id.clone()),
            from: Some(edge.from.clone()),
            to: Some(edge.to.clone()),
            cycle_id: None,
            cycle_witness: Vec::new(),
            source_refs,
        });
    }

    Ok(findings)
}


pub fn evaluate_no_new_cycles(
    id: &str,
    severity: Severity,
    reason: Option<&str>,
    description: Option<&str>,
    cycle_diffs: &[CycleDiff],
    head: &SnapshotGraph,
    all_head_modules: &[String],
    ambiguous_renames: &[String],
) -> Vec<RuleFinding> {
    let mut findings = Vec::new();

    for cd in cycle_diffs {
        if cd.classification != "new" && cd.classification != "expanded" {
            continue;
        }

        let witness_short: Vec<String> = cd
            .witness_path
            .iter()
            .map(|p| short_label(p, all_head_modules))
            .collect();

        let cycle_chain =
            if witness_short.len() >= 2 && witness_short.first() == witness_short.last() {
                let ring = &witness_short[..witness_short.len() - 1];
                let min_pos = ring
                    .iter()
                    .enumerate()
                    .min_by(|(_, a), (_, b)| a.cmp(b))
                    .map(|(i, _)| i)
                    .unwrap_or(0);
                let mut rotated: Vec<String> = ring[min_pos..].to_vec();
                rotated.extend_from_slice(&ring[..min_pos]);
                rotated.push(rotated[0].clone());
                rotated.join(" → ")
            } else if witness_short.is_empty() {
                cd.members.join(" → ")
            } else {
                witness_short.join(" → ")
            };

        let closing_step: Option<&CycleStep> = cd
            .closing_edge
            .as_ref()
            .or_else(|| cd.witness_steps.first());

        let short_why = if let Some(step) = closing_step {
            let from_s = short_label(&step.from, all_head_modules);
            let to_s = short_label(&step.to, all_head_modules);
            format!("{from_s} now imports {to_s}, closing {cycle_chain}.")
        } else if let Some(r) = reason {
            format!("{r} ({cycle_chain})")
        } else {
            format!("New dependency cycle: {cycle_chain}.")
        };

        let detail = description
            .map(|d| format!(" {d}"))
            .unwrap_or_default();

        let closing_loc = closing_step
            .and_then(|s| s.span.map(|sp| format!(" ({}:{})", s.from, sp.start_line)))
            .unwrap_or_default();

        let explanation = format!("[{id}] {short_why}{closing_loc}{detail}");

        let source_refs: Vec<SourceRef> = cd
            .witness_steps
            .iter()
            .map(|step| SourceRef {
                file: step.from.clone(),
                span: step.span,
                label: Some(match &step.specifier {
                    Some(spec) => format!("imports '{}' -> {}", spec, step.to),
                    None => format!("imports {}", step.to),
                }),
            })
            .collect();

        let (evidence, evidence_notes) = assess_cycle_evidence(cd, head, ambiguous_renames);
        let fingerprint = compute_cycle_fingerprint(id, &cd.members);

        findings.push(RuleFinding {
            id: format!("finding:{id}:{}", cd.id),
            fingerprint,
            rule_id: id.to_string(),
            rule_type: "no_new_cycles".to_string(),
            status: FindingStatus::New,
            severity,
            evidence,
            evidence_notes,
            origin: RuleOrigin::ApprovedRule,
            disposition: FindingDisposition::None,
            matched_ignore_id: None,
            mode: "evaluated".to_string(),
            short_why,
            explanation,
            edge_id: closing_step.map(|s| format!("{}->{}", s.from, s.to)),
            from: closing_step.map(|s| s.from.clone()),
            to: closing_step.map(|s| s.to.clone()),
            cycle_id: Some(cd.id.clone()),
            cycle_witness: cd.witness_steps.clone(),
            source_refs,
        });
    }

    findings
}

pub fn evaluate_rules(
    rules: &[RuleDefinition],
    base: &SnapshotGraph,
    head: &SnapshotGraph,
    base_to_head_renames: &BTreeMap<String, String>,
    ambiguous_renames: &[String],
    added_edges: &[DiffEdge],
    cycle_diffs_by_type_mode: &(Vec<CycleDiff>, Vec<CycleDiff>),
) -> Result<Vec<RuleFinding>, String> {
    let mut findings = Vec::new();
    let head_module_ids: Vec<String> = head.modules.iter().map(|m| m.id.clone()).collect();
    let _ = added_edges;

    for rule in rules {
        match rule {
            RuleDefinition::ForbidImport {
                id,
                from,
                to,
                severity,
                include_type_only,
                reason,
                description,
            } => {
                let mut f = evaluate_forbid_import(
                    id,
                    from,
                    to,
                    *severity,
                    *include_type_only,
                    reason.as_deref(),
                    description.as_deref(),
                    base,
                    head,
                    base_to_head_renames,
                    ambiguous_renames,
                )?;
                findings.append(&mut f);
            }
            RuleDefinition::NoNewCycles {
                id,
                severity,
                include_type_only,
                reason,
                description,
            } => {
                let cdiffs = if *include_type_only {
                    &cycle_diffs_by_type_mode.1
                } else {
                    &cycle_diffs_by_type_mode.0
                };
                let mut f = evaluate_no_new_cycles(
                    id,
                    *severity,
                    reason.as_deref(),
                    description.as_deref(),
                    cdiffs,
                    head,
                    &head_module_ids,
                    ambiguous_renames,
                );
                findings.append(&mut f);
            }
        }
    }

    findings.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(findings)
}
