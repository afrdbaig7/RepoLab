use crate::{
    detect_cycles,
    types::{GraphEdge, RelationKind, ResolutionStatus, SnapshotGraph, SourceSpan},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannedEdge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangePlan {
    pub name: String,
    #[serde(default)]
    pub rationale: String,
    #[serde(default)]
    pub remove_edge_ids: Vec<String>,
    #[serde(default)]
    pub add_edges: Vec<PlannedEdge>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LabRequest {
    pub focus_file: String,
    pub boundary_file: Option<String>,
    #[serde(default)]
    pub include_type_only: bool,
    #[serde(default)]
    pub plans: Vec<ChangePlan>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabStep {
    pub from: String,
    pub to: String,
    pub origin: String,
    pub kinds: Vec<RelationKind>,
    pub span: Option<SourceSpan>,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabPath {
    pub file: String,
    pub reason: String,
    pub files: Vec<String>,
    pub steps: Vec<LabStep>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationCheck {
    pub status: String,
    pub path: Option<LabPath>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabOutcome {
    pub edge_count: usize,
    pub affected_count: usize,
    pub affected_files: Vec<String>,
    pub witnesses: Vec<LabPath>,
    pub entry_point_count: usize,
    pub entry_points: Vec<LabPath>,
    pub paths_truncated: bool,
    pub cycle_groups: Vec<Vec<String>>,
    pub isolation: Option<IsolationCheck>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanResult {
    pub plan: ChangePlan,
    pub outcome: LabOutcome,
    pub newly_affected_files: Vec<String>,
    pub no_longer_affected_files: Vec<String>,
    pub introduced_cycle_groups: Vec<Vec<String>>,
    pub resolved_cycle_groups: Vec<Vec<String>>,
    pub touched_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabReport {
    pub schema_version: String,
    pub origin: String,
    pub commit_id: String,
    pub content_identity: Option<String>,
    pub analyzer_version: String,
    pub config_fingerprint: String,
    pub completeness: String,
    pub request: LabRequest,
    pub baseline: LabOutcome,
    pub plans: Vec<PlanResult>,
    pub notes: Vec<String>,
}

fn adjacency(edges: &[GraphEdge], reverse: bool) -> BTreeMap<String, Vec<String>> {
    let mut map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for edge in edges {
        let (from, to) = if reverse {
            (&edge.to, &edge.from)
        } else {
            (&edge.from, &edge.to)
        };
        map.entry(from.clone()).or_default().push(to.clone());
    }
    for values in map.values_mut() {
        values.sort();
        values.dedup();
    }
    map
}

// Each node is visited once. Parent pointers are shortest witnesses toward the start.
fn walk(start: &str, map: &BTreeMap<String, Vec<String>>) -> BTreeMap<String, String> {
    let mut parent = BTreeMap::from([(start.to_string(), start.to_string())]);
    let mut queue = VecDeque::from([start.to_string()]);
    while let Some(current) = queue.pop_front() {
        for next in map.get(&current).into_iter().flatten() {
            if !parent.contains_key(next) {
                parent.insert(next.clone(), current.clone());
                queue.push_back(next.clone());
            }
        }
    }
    parent
}

fn witness(
    start: &str,
    destination: &str,
    parent: &BTreeMap<String, String>,
    reverse: bool,
    edges: &BTreeMap<(&str, &str), &GraphEdge>,
    proposed: &BTreeSet<(String, String)>,
    reason: &str,
) -> LabPath {
    let mut files = vec![destination.to_string()];
    let mut current = destination;
    while current != start {
        current = &parent[current];
        files.push(current.to_string());
    }
    if !reverse {
        files.reverse();
    }
    let truncated = files.len() > 64;
    // Preserve the real ordering. A truncated witness never pretends to reach its destination.
    files.truncate(64);
    let steps = files
        .windows(2)
        .map(|pair| {
            let edge = edges[&(pair[0].as_str(), pair[1].as_str())];
            let origin = if proposed.contains(&(pair[0].clone(), pair[1].clone())) {
                "proposed"
            } else {
                "snapshot"
            };
            let evidence = edge.evidence.first();
            LabStep {
                from: pair[0].clone(),
                to: pair[1].clone(),
                origin: origin.into(),
                kinds: edge.kinds.clone(),
                span: evidence.map(|ev| ev.span),
                snippet: evidence.map(|ev| ev.raw_snippet.clone()),
            }
        })
        .collect();
    LabPath {
        file: destination.into(),
        reason: reason.into(),
        files,
        steps,
        truncated,
    }
}

fn outcome(
    snapshot: &SnapshotGraph,
    request: &LabRequest,
    edges: &[GraphEdge],
    proposed: &BTreeSet<(String, String)>,
    entry_points: &BTreeMap<String, String>,
) -> LabOutcome {
    let reverse = walk(&request.focus_file, &adjacency(edges, true));
    let edge_map = edges
        .iter()
        .map(|e| ((e.from.as_str(), e.to.as_str()), e))
        .collect();
    let affected_files: Vec<String> = reverse
        .keys()
        .filter(|id| **id != request.focus_file)
        .cloned()
        .collect();
    let witnesses: Vec<LabPath> = affected_files
        .iter()
        .take(100)
        .map(|file| {
            witness(
                &request.focus_file,
                file,
                &reverse,
                true,
                &edge_map,
                proposed,
                "depends on the focus file",
            )
        })
        .collect();
    let hits: Vec<_> = reverse
        .keys()
        .filter(|id| entry_points.contains_key(*id))
        .collect();
    let entries: Vec<LabPath> = hits
        .iter()
        .take(50)
        .map(|file| {
            witness(
                &request.focus_file,
                file,
                &reverse,
                true,
                &edge_map,
                proposed,
                &entry_points[*file],
            )
        })
        .collect();
    let isolation = request.boundary_file.as_ref().map(|target| {
        let forward = walk(&request.focus_file, &adjacency(edges, false));
        if forward.contains_key(target) {
            IsolationCheck {
                status: "reachable".into(),
                path: Some(witness(
                    &request.focus_file,
                    target,
                    &forward,
                    false,
                    &edge_map,
                    proposed,
                    "dependency path to the boundary",
                )),
            }
        } else {
            IsolationCheck {
                status: if snapshot.meta.completeness == "complete"
                    && snapshot.unresolved.is_empty()
                    && !snapshot.modules.iter().any(|m| m.partial_parse)
                {
                    "no_path_in_analyzed_graph"
                } else {
                    "unknown"
                }
                .into(),
                path: None,
            }
        }
    });
    let modules: Vec<_> = snapshot.modules.iter().map(|m| m.id.clone()).collect();
    let cycle_groups = detect_cycles(&modules, edges, true, None)
        .into_iter()
        .map(|c| c.members)
        .collect();
    let paths_truncated = affected_files.len() > witnesses.len()
        || hits.len() > entries.len()
        || witnesses.iter().chain(&entries).any(|p| p.truncated)
        || isolation
            .as_ref()
            .and_then(|i| i.path.as_ref())
            .is_some_and(|p| p.truncated);
    LabOutcome {
        edge_count: edges.len(),
        affected_count: affected_files.len(),
        affected_files,
        witnesses,
        entry_point_count: hits.len(),
        entry_points: entries,
        paths_truncated,
        cycle_groups,
        isolation,
    }
}

pub fn evaluate_change_lab(
    snapshot: &SnapshotGraph,
    request: LabRequest,
) -> Result<LabReport, String> {
    if snapshot.modules.len() > 2000 || snapshot.edges.len() > 20000 {
        return Err(
            "Change Lab supports up to 2,000 analyzed files and 20,000 dependencies per snapshot."
                .into(),
        );
    }
    let modules: BTreeSet<_> = snapshot.modules.iter().map(|m| m.id.as_str()).collect();
    if !modules.contains(request.focus_file.as_str()) {
        return Err("Choose an analyzed focus file.".into());
    }
    if let Some(boundary) = &request.boundary_file {
        if !modules.contains(boundary.as_str()) || boundary == &request.focus_file {
            return Err("Choose a different analyzed file as the isolation boundary.".into());
        }
    }
    if request.plans.len() > 4 {
        return Err("Compare at most four plans.".into());
    }
    let edges: Vec<GraphEdge> = snapshot
        .edges
        .iter()
        .filter(|e| request.include_type_only || !e.is_type_only)
        .cloned()
        .collect();
    // Use the same entry-point candidates for all alternatives so adding a cycle
    // cannot hide a former root by changing its degree.
    let incoming: BTreeSet<_> = edges.iter().map(|e| e.to.as_str()).collect();
    let mut entry_points = BTreeMap::new();
    for module in &snapshot.modules {
        let framework_entry = module
            .frameworks
            .iter()
            .any(|f| f.kind.contains("route") || f.kind.contains("page"));
        if framework_entry {
            entry_points.insert(module.id.clone(), "framework route candidate".into());
        } else if !incoming.contains(module.id.as_str()) {
            entry_points.insert(
                module.id.clone(),
                "root of the analyzed dependency graph".into(),
            );
        }
    }
    let baseline = outcome(snapshot, &request, &edges, &BTreeSet::new(), &entry_points);
    let mut names = BTreeSet::new();
    let mut plans = Vec::new();
    for plan in &request.plans {
        if plan.name.trim().is_empty()
            || plan.name.len() > 80
            || !names.insert(plan.name.trim().to_lowercase())
        {
            return Err("Use a distinct plan name with 1 to 80 characters.".into());
        }
        if plan.rationale.len() > 4000 || plan.add_edges.len() + plan.remove_edge_ids.len() > 24 {
            return Err(
                "Each plan supports 24 dependency edits and a rationale of up to 4,000 characters."
                    .into(),
            );
        }
        let removals: BTreeSet<_> = plan.remove_edge_ids.iter().map(String::as_str).collect();
        if removals.len() != plan.remove_edge_ids.len()
            || removals.iter().any(|id| !edges.iter().any(|e| e.id == *id))
        {
            return Err(
                "A removed dependency is duplicate, unknown, or excluded by the type-only setting."
                    .into(),
            );
        }
        let mut next: Vec<_> = edges
            .iter()
            .filter(|e| !removals.contains(e.id.as_str()))
            .cloned()
            .collect();
        let mut touched = BTreeSet::new();
        for edge in edges.iter().filter(|e| removals.contains(e.id.as_str())) {
            touched.insert(edge.from.clone());
        }
        let mut proposed = BTreeSet::new();
        for added in &plan.add_edges {
            if !modules.contains(added.from.as_str()) || !modules.contains(added.to.as_str()) {
                return Err(
                    "Proposed connections must link analyzed files in this snapshot.".into(),
                );
            }
            if next
                .iter()
                .any(|e| e.from == added.from && e.to == added.to)
            {
                return Err(
                    "A proposed connection duplicates an existing or proposed dependency.".into(),
                );
            }
            if edges.iter().any(|e| {
                removals.contains(e.id.as_str()) && e.from == added.from && e.to == added.to
            }) {
                return Err(
                    "Remove and re-add of the same connection has no modeled effect.".into(),
                );
            }
            proposed.insert((added.from.clone(), added.to.clone()));
            touched.insert(added.from.clone());
            next.push(GraphEdge {
                id: format!("proposed-{}", next.len()),
                from: added.from.clone(),
                to: added.to.clone(),
                kinds: vec![RelationKind::Import],
                is_type_only: false,
                resolution_state: ResolutionStatus::Resolved,
                evidence: vec![],
            });
        }
        next.sort_by(|a, b| (&a.from, &a.to).cmp(&(&b.from, &b.to)));
        let result = outcome(snapshot, &request, &next, &proposed, &entry_points);
        let newly_affected_files = result
            .affected_files
            .iter()
            .filter(|f| !baseline.affected_files.contains(f))
            .cloned()
            .collect();
        let no_longer_affected_files = baseline
            .affected_files
            .iter()
            .filter(|f| !result.affected_files.contains(f))
            .cloned()
            .collect();
        let introduced_cycle_groups = result
            .cycle_groups
            .iter()
            .filter(|g| !baseline.cycle_groups.contains(g))
            .cloned()
            .collect();
        let resolved_cycle_groups = baseline
            .cycle_groups
            .iter()
            .filter(|g| !result.cycle_groups.contains(g))
            .cloned()
            .collect();
        plans.push(PlanResult {
            plan: plan.clone(),
            outcome: result,
            newly_affected_files,
            no_longer_affected_files,
            introduced_cycle_groups,
            resolved_cycle_groups,
            touched_files: touched.into_iter().collect(),
        });
    }
    let mut notes = vec![
        "Graph simulation only. No source files are edited, imports resolved again, or tests run.".into(),
        "Dependency reachability identifies possible structural impact, not execution, failure probability, or test coverage.".into(),
        "Entry points are candidates fixed from the baseline. Root files can also be utilities or tests.".into(),
        "A removed connection models removing every analyzed import between those files. Proposed connections have no source evidence.".into(),
        "No path means no path in this analyzed graph. External dependencies and excluded files are outside this model.".into(),
    ];
    if snapshot.meta.completeness != "complete" || !snapshot.unresolved.is_empty() {
        notes.push(format!(
            "Analysis has {} unresolved or dynamic references. Absence of a path is inconclusive.",
            snapshot.unresolved.len()
        ));
    }
    Ok(LabReport {
        schema_version: "repolab.change-lab.v1".into(),
        origin: "graph_simulation".into(),
        commit_id: snapshot.meta.commit_id.clone(),
        content_identity: snapshot
            .meta
            .provenance
            .as_ref()
            .map(|p| p.content_identity.clone()),
        analyzer_version: snapshot.meta.analyzer_version.clone(),
        config_fingerprint: snapshot.meta.config_fingerprint.clone(),
        completeness: snapshot.meta.completeness.clone(),
        request,
        baseline,
        plans,
        notes,
    })
}
