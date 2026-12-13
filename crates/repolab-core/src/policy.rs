use crate::cycles::detect_cycles;
use crate::rules::{build_glob_set, compute_cycle_fingerprint, compute_forbid_import_fingerprint};
use crate::types::{
    BaselineEntry, BaselineFile, ENGINE_VERSION, EvidenceLevel, FindingDisposition, FindingStatus,
    IgnoreEntry, IgnoreEvaluation, PolicyEvaluationMeta, PolicyOptions, RuleDefinition,
    RuleFinding, RuleOrigin, RuleSet, Severity, SnapshotGraph,
};
use std::collections::{BTreeMap, BTreeSet};

fn major_version(ver: &str) -> &str {
    ver.split('.').next().unwrap_or(ver)
}

fn is_expired(expires: Option<&str>, eval_date: &str) -> bool {
    let Some(exp) = expires else {
        return false;
    };
    let exp_clean = exp.trim();
    if exp_clean.is_empty() {
        return false;
    }
    let exp_day: String = exp_clean.chars().take(10).collect();
    let eval_day: String = eval_date.trim().chars().take(10).collect();
    if exp_day.len() < 10 || eval_day.len() < 10 {
        return false;
    }
    eval_day > exp_day
}

fn ignore_matches_finding(entry: &IgnoreEntry, finding: &RuleFinding) -> Result<bool, String> {
    if entry.rule_id != finding.rule_id && entry.rule_id != "*" {
        return Ok(false);
    }

    if let Some(from_pat) = &entry.from {
        let gs = build_glob_set(&[from_pat.clone()])?;
        let mut matched_from = finding
            .from
            .as_deref()
            .map(|f| gs.is_match(f))
            .unwrap_or(false);
        if !matched_from && !finding.cycle_witness.is_empty() {
            matched_from = finding
                .cycle_witness
                .iter()
                .any(|s| gs.is_match(&s.from) || gs.is_match(&s.to));
        }
        if !matched_from {
            return Ok(false);
        }
    }

    if let Some(to_pat) = &entry.to {
        let gs = build_glob_set(&[to_pat.clone()])?;
        let mut matched_to = finding
            .to
            .as_deref()
            .map(|t| gs.is_match(t))
            .unwrap_or(false);
        if !matched_to && !finding.cycle_witness.is_empty() {
            matched_to = finding
                .cycle_witness
                .iter()
                .any(|s| gs.is_match(&s.to) || gs.is_match(&s.from));
        }
        if !matched_to {
            return Ok(false);
        }
    }

    Ok(true)
}

pub fn apply_policy_to_findings(
    findings: &mut [RuleFinding],
    overall_completeness: &str,
    opts: &PolicyOptions,
) -> Result<PolicyEvaluationMeta, String> {
    let mut baseline_fps: BTreeSet<String> = BTreeSet::new();
    let (baseline_status, baseline_revision, baseline_note) = match &opts.baseline {
        None => ("none".to_string(), None, None),
        Some(bl) => {
            if bl.version != "1" {
                (
                    "incompatible".to_string(),
                    Some(bl.baseline_revision.clone()),
                    Some(format!("Unsupported baseline version '{}'.", bl.version)),
                )
            } else if major_version(&bl.analyzer_version) != major_version(ENGINE_VERSION) {
                (
                    "incompatible".to_string(),
                    Some(bl.baseline_revision.clone()),
                    Some(format!(
                        "Baseline analyzer version '{}' is incompatible with engine '{}'.",
                        bl.analyzer_version, ENGINE_VERSION
                    )),
                )
            } else {
                for entry in &bl.entries {
                    baseline_fps.insert(entry.fingerprint.clone());
                }
                if !bl.policy_fingerprint.is_empty()
                    && !opts.policy_fingerprint.is_empty()
                    && bl.policy_fingerprint != opts.policy_fingerprint
                {
                    (
                        "compatible_policy_changed".to_string(),
                        Some(bl.baseline_revision.clone()),
                        Some(
                            "Baseline policy fingerprint differs from current trusted policy; matching rule fingerprints still apply."
                                .to_string(),
                        ),
                    )
                } else {
                    (
                        "compatible".to_string(),
                        Some(bl.baseline_revision.clone()),
                        None,
                    )
                }
            }
        }
    };

    let ignores = opts
        .ignores
        .as_ref()
        .map(|ig| ig.ignores.clone())
        .unwrap_or_default();

    let mut ignore_matches: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for ig in &ignores {
        ignore_matches.insert(ig.id.clone(), Vec::new());
    }

    for finding in findings.iter_mut() {
        if finding.status == FindingStatus::Resolved {
            continue;
        }

        let mut active_ignore: Option<&IgnoreEntry> = None;
        let mut expired_ignore: Option<&IgnoreEntry> = None;

        for ig in &ignores {
            if ignore_matches_finding(ig, finding)? {
                ignore_matches
                    .entry(ig.id.clone())
                    .or_default()
                    .push(finding.id.clone());
                if is_expired(ig.expires.as_deref(), &opts.eval_date) {
                    if expired_ignore.is_none() {
                        expired_ignore = Some(ig);
                    }
                } else if active_ignore.is_none() {
                    active_ignore = Some(ig);
                }
            }
        }

        if let Some(ig) = active_ignore {
            finding.disposition = FindingDisposition::Ignored;
            finding.matched_ignore_id = Some(ig.id.clone());
        } else if let Some(exp_ig) = expired_ignore {
            finding.disposition = FindingDisposition::IgnoredExpired;
            finding.matched_ignore_id = Some(exp_ig.id.clone());
        } else if baseline_fps.contains(&finding.fingerprint) {
            finding.disposition = FindingDisposition::Baselined;
        } else {
            finding.disposition = FindingDisposition::None;
        }
    }

    let ignore_evaluations: Vec<IgnoreEvaluation> = ignores
        .iter()
        .map(|ig| {
            let matched_ids = ignore_matches.get(&ig.id).cloned().unwrap_or_default();
            let expired = is_expired(ig.expires.as_deref(), &opts.eval_date);
            let status = if expired {
                "expired".to_string()
            } else if matched_ids.is_empty() {
                "unmatched".to_string()
            } else {
                "matched".to_string()
            };
            IgnoreEvaluation {
                id: ig.id.clone(),
                rule_id: ig.rule_id.clone(),
                status,
                reason: ig.reason.clone(),
                expires: ig.expires.clone(),
                matched_finding_ids: matched_ids,
            }
        })
        .collect();

    let blocking_new_violations = findings
        .iter()
        .filter(|f| {
            f.origin == RuleOrigin::ApprovedRule
                && f.status == FindingStatus::New
                && f.severity == Severity::Blocking
                && f.evidence == EvidenceLevel::Confirmed
                && f.disposition != FindingDisposition::Ignored
                && f.disposition != FindingDisposition::Baselined
        })
        .count();

    let incomplete_findings = findings
        .iter()
        .filter(|f| f.status != FindingStatus::Resolved && f.evidence == EvidenceLevel::Incomplete)
        .count();

    let (policy_passed, exit_code) = if !opts.enforce {
        (true, 0)
    } else if baseline_status == "incompatible" {
        (false, 1)
    } else if blocking_new_violations > 0 {
        (false, 2)
    } else if opts.strict_incomplete
        && (overall_completeness != "complete" || incomplete_findings > 0)
    {
        (false, 3)
    } else {
        (true, 0)
    };

    Ok(PolicyEvaluationMeta {
        policy_revision: opts.policy_revision.clone(),
        policy_fingerprint: opts.policy_fingerprint.clone(),
        enforce: opts.enforce,
        strict_incomplete: opts.strict_incomplete,
        baseline_status,
        baseline_revision,
        baseline_note,
        proposed_policy_changes: opts.proposed_policy_changes.clone(),
        ignore_evaluations,
        policy_passed,
        exit_code,
    })
}

pub fn generate_baseline_file(
    graph: &SnapshotGraph,
    rule_set: &RuleSet,
    policy_fingerprint: &str,
    generated_at: &str,
) -> Result<BaselineFile, String> {
    let mut entries_map: BTreeMap<String, BaselineEntry> = BTreeMap::new();
    let mod_ids: Vec<String> = graph.modules.iter().map(|m| m.id.clone()).collect();

    for rule in &rule_set.rules {
        match rule {
            RuleDefinition::ForbidImport {
                id,
                from,
                to,
                include_type_only,
                reason,
                ..
            } => {
                let from_set = build_glob_set(from)?;
                let to_set = build_glob_set(to)?;
                for edge in &graph.edges {
                    if !*include_type_only && edge.is_type_only {
                        continue;
                    }
                    if from_set.is_match(&edge.from) && to_set.is_match(&edge.to) {
                        let fp = compute_forbid_import_fingerprint(id, &edge.from, &edge.to);
                        entries_map.insert(
                            fp.clone(),
                            BaselineEntry {
                                fingerprint: fp,
                                rule_id: id.clone(),
                                rule_type: "forbid_import".to_string(),
                                from: Some(edge.from.clone()),
                                to: Some(edge.to.clone()),
                                cycle_members: Vec::new(),
                                note: reason.clone(),
                            },
                        );
                    }
                }
            }
            RuleDefinition::NoNewCycles {
                id,
                include_type_only,
                reason,
                ..
            } => {
                let cycles = detect_cycles(&mod_ids, &graph.edges, *include_type_only, None);
                for cyc in cycles {
                    let fp = compute_cycle_fingerprint(id, &cyc.members);
                    entries_map.insert(
                        fp.clone(),
                        BaselineEntry {
                            fingerprint: fp,
                            rule_id: id.clone(),
                            rule_type: "no_new_cycles".to_string(),
                            from: None,
                            to: None,
                            cycle_members: cyc.members,
                            note: reason.clone(),
                        },
                    );
                }
            }
        }
    }

    Ok(BaselineFile {
        version: "1".to_string(),
        analyzer_version: ENGINE_VERSION.to_string(),
        policy_fingerprint: policy_fingerprint.to_string(),
        baseline_revision: graph.meta.commit_id.clone(),
        generated_at: generated_at.to_string(),
        entries: entries_map.into_values().collect(),
    })
}
