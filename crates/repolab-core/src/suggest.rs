use crate::types::{
    CandidateRuleSuggestion, ENGINE_VERSION, REPORT_SCHEMA_VERSION, RuleDefinition, RuleOrigin,
    RuleSet, RuleSuggestionsReport, Severity, SnapshotGraph, SourceRef,
};
use std::collections::{BTreeMap, BTreeSet};

fn group_glob(group: &str) -> String {
    if group == "(root)" {
        "*".to_string()
    } else {
        format!("{group}/**")
    }
}

pub fn suggest_candidate_rules(
    graph: &SnapshotGraph,
    existing_rules: Option<&RuleSet>,
) -> RuleSuggestionsReport {
    let mut group_modules: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut module_to_group: BTreeMap<String, String> = BTreeMap::new();

    for m in &graph.modules {
        module_to_group.insert(m.id.clone(), m.group.clone());
        if m.group != "(root)" {
            group_modules
                .entry(m.group.clone())
                .or_default()
                .push(m.id.clone());
        }
    }

    let mut group_edge_counts: BTreeMap<(String, String), u32> = BTreeMap::new();
    let mut group_sample_refs: BTreeMap<(String, String), Vec<SourceRef>> = BTreeMap::new();

    for edge in &graph.edges {
        if edge.is_type_only {
            continue;
        }
        let Some(g_from) = module_to_group.get(&edge.from) else {
            continue;
        };
        let Some(g_to) = module_to_group.get(&edge.to) else {
            continue;
        };
        if g_from == g_to || g_from == "(root)" || g_to == "(root)" {
            continue;
        }
        *group_edge_counts
            .entry((g_from.clone(), g_to.clone()))
            .or_insert(0) += 1;

        if let Some(ev) = edge.evidence.first() {
            let refs = group_sample_refs
                .entry((g_from.clone(), g_to.clone()))
                .or_default();
            if refs.len() < 3 {
                refs.push(SourceRef {
                    file: ev.source_path.clone(),
                    span: Some(ev.span),
                    label: Some(ev.raw_snippet.clone()),
                });
            }
        }
    }

    let existing_ids: BTreeSet<String> = existing_rules
        .map(|rs| rs.rules.iter().map(|r| r.id().to_string()).collect())
        .unwrap_or_default();

    let groups: Vec<String> = group_modules.keys().cloned().collect();
    let mut scored_candidates: Vec<(i32, String, String, u32)> = Vec::new();

    for g_from in &groups {
        for g_to in &groups {
            if g_from == g_to {
                continue;
            }
            let forward_count = *group_edge_counts
                .get(&(g_from.clone(), g_to.clone()))
                .unwrap_or(&0);
            if forward_count > 0 {
                continue;
            }
            let reverse_count = *group_edge_counts
                .get(&(g_to.clone(), g_from.clone()))
                .unwrap_or(&0);

            // Prioritize reverse-layer invariants (if g_to imports g_from, suggest forbidding g_from -> g_to)
            // and well-known architectural boundary pairs (ui -> db, db -> ui/api, core -> ui).
            let mut score = if reverse_count > 0 { 10 } else { 1 };
            let f_low = g_from.to_lowercase();
            let t_low = g_to.to_lowercase();
            if (f_low.contains("db") || f_low.contains("data") || f_low.contains("repo"))
                && (t_low.contains("ui") || t_low.contains("api") || t_low.contains("web"))
            {
                score += 8;
            }
            if (f_low.contains("ui") || f_low.contains("view"))
                && (t_low.contains("db") || t_low.contains("repo") || t_low.contains("sql"))
            {
                score += 8;
            }
            if reverse_count > 0 || score >= 8 {
                scored_candidates.push((score, g_from.clone(), g_to.clone(), reverse_count));
            }
        }
    }

    scored_candidates.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.3.cmp(&a.3))
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });

    let mut suggestions = Vec::new();
    let short_sha: String = graph.meta.commit_id.chars().take(7).collect();

    for (_score, g_from, g_to, reverse_count) in scored_candidates.into_iter().take(5) {
        let slug_from = g_from.replace('/', "-");
        let slug_to = g_to.replace('/', "-");
        let rule_id = format!("candidate-no-{slug_from}-to-{slug_to}");
        if existing_ids.contains(&rule_id) {
            continue;
        }

        let from_mods = group_modules.get(&g_from).cloned().unwrap_or_default();
        let to_mods = group_modules.get(&g_to).cloned().unwrap_or_default();
        let mut supporting_modules = from_mods;
        supporting_modules.extend(to_mods);

        let reason = format!(
            "Observed 0 runtime imports from '{}' to '{}' in snapshot {} (candidate boundary).",
            g_from, g_to, short_sha
        );
        let description = if reverse_count > 0 {
            format!(
                "'{}' currently depends on '{}' ({} resolved edge(s)); keeping '{}' independent of '{}' preserves unidirectional layering.",
                g_to, g_from, reverse_count, g_from, g_to
            )
        } else {
            format!(
                "No imports exist between '{}' and '{}' in this snapshot.",
                g_from, g_to
            )
        };

        let mut assumptions = vec![
            format!(
                "Evaluated {} resolved runtime edges across {} analyzed JS/TS modules in commit {}.",
                graph.stats.edge_count, graph.stats.module_count, short_sha
            ),
            "Observing zero imports in a snapshot is evidence about that snapshot only, not proof of future design intent.".to_string(),
        ];
        if graph.stats.unresolved_count + graph.stats.dynamic_count > 0 {
            assumptions.push(format!(
                "Snapshot has {} unresolved and {} dynamic import(s) that could conceal unmapped cross-group dependencies.",
                graph.stats.unresolved_count, graph.stats.dynamic_count
            ));
        }

        let scope_note = format!(
            "Supported scope: JS/TS static & static-dynamic imports ({} completeness). Review and move into .repolab/rules.json to approve.",
            graph.meta.completeness
        );

        let source_refs = group_sample_refs
            .get(&(g_to.clone(), g_from.clone()))
            .cloned()
            .unwrap_or_default();

        suggestions.push(CandidateRuleSuggestion {
            id: rule_id.clone(),
            rule: RuleDefinition::ForbidImport {
                id: rule_id,
                from: vec![group_glob(&g_from)],
                to: vec![group_glob(&g_to)],
                severity: Severity::Advisory,
                include_type_only: false,
                reason: Some(reason),
                description: Some(description),
            },
            origin: RuleOrigin::CandidateRule,
            severity: Severity::Advisory,
            from_group: g_from,
            to_group: g_to,
            observed_edge_count: reverse_count,
            supporting_modules,
            assumptions,
            scope_note,
            source_refs,
        });
    }

    let recommended_ruleset = RuleSet {
        version: "1".to_string(),
        rules: suggestions.iter().map(|s| s.rule.clone()).collect(),
    };
    let recommended_rules_json =
        serde_json::to_string_pretty(&recommended_ruleset).unwrap_or_else(|_| "{}".to_string());

    RuleSuggestionsReport {
        schema_version: REPORT_SCHEMA_VERSION.to_string(),
        analyzer_version: ENGINE_VERSION.to_string(),
        commit_id: graph.meta.commit_id.clone(),
        ref_name: graph.meta.ref_name.clone(),
        completeness: graph.meta.completeness.clone(),
        completeness_notes: graph.meta.completeness_notes.clone(),
        suggestions,
        recommended_rules_json,
    }
}


