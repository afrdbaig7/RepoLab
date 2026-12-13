use crate::types::{
    BlastRadiusReport, DiffEdge, GraphEdge, ImpactEntryPointHit, ImpactWitnessStep, ModuleBlastRadius,
    ModuleChange, OwnershipSummary, SnapshotGraph,
};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const MAX_VISITED_NODES: usize = 2000;
const MAX_PATHS_PER_MODULE: usize = 50;

fn is_convention_entry_point(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    let stem = base.split('.').next().unwrap_or(base);
    if matches!(stem, "index" | "main" | "app" | "cli" | "server" | "page" | "route")
        && (lower.starts_with("src/")
            || lower.starts_with("app/")
            || lower.starts_with("pages/")
            || lower.starts_with("bin/"))
    {
        return true;
    }
    lower.contains("/routes/") || lower.starts_with("src/routes/") || lower.starts_with("pages/")
}

fn identify_entry_points(snapshot: &SnapshotGraph) -> BTreeMap<String, String> {
    let mut entry_points = BTreeMap::new();
    for m in &snapshot.modules {
        if m.in_degree == 0 {
            entry_points.insert(m.id.clone(), "zero_in_degree".to_string());
        } else if is_convention_entry_point(&m.id) {
            entry_points.insert(m.id.clone(), "convention_route_or_entry".to_string());
        }
    }
    entry_points
}

fn reverse_bfs_impact(
    start_module: &str,
    snapshot: &SnapshotGraph,
    snapshot_label: &str,
    ownership: Option<&OwnershipSummary>,
) -> (Vec<ImpactEntryPointHit>, bool) {
    let module_exists = snapshot.modules.iter().any(|m| m.id == start_module);
    if !module_exists {
        return (Vec::new(), false);
    }

    let entry_points = identify_entry_points(snapshot);

    // Build reverse adjacency: target -> sorted Vec<importer> and forward edge lookup
    let mut rev_adj: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    let mut edge_lookup: BTreeMap<(&str, &str), &GraphEdge> = BTreeMap::new();
    for edge in &snapshot.edges {
        rev_adj
            .entry(edge.to.as_str())
            .or_default()
            .insert(edge.from.as_str());
        edge_lookup
            .entry((edge.from.as_str(), edge.to.as_str()))
            .or_insert(edge);
    }

    let mut queue: VecDeque<(&str, u32)> = VecDeque::new();
    let mut visited: BTreeSet<&str> = BTreeSet::new();
    // next_toward_target[node] = the node it directly imports along shortest path to start_module
    let mut next_toward_target: BTreeMap<&str, &str> = BTreeMap::new();
    let mut hits: Vec<ImpactEntryPointHit> = Vec::new();
    let mut truncated = false;

    visited.insert(start_module);
    queue.push_back((start_module, 0));

    while let Some((cur, dist)) = queue.pop_front() {
        if let Some(ep_kind) = entry_points.get(cur) {
            // Reconstruct forward path: cur (entry point) -> ... -> start_module
            let mut witness_path = vec![cur.to_string()];
            let mut witness_steps = Vec::new();
            let mut walk = cur;
            while walk != start_module {
                let Some(&nxt) = next_toward_target.get(walk) else {
                    break;
                };
                let edge_opt = edge_lookup.get(&(walk, nxt)).copied();
                let first_ev = edge_opt.and_then(|e| e.evidence.first());
                witness_steps.push(ImpactWitnessStep {
                    from: walk.to_string(),
                    to: nxt.to_string(),
                    span: first_ev.map(|ev| ev.span),
                    specifier: first_ev.map(|ev| ev.specifier.clone()),
                });
                witness_path.push(nxt.to_string());
                walk = nxt;
            }

            let declared_owners = ownership
                .and_then(|o| o.modules.get(cur))
                .map(|m| m.declared_owners.clone())
                .unwrap_or_default();

            hits.push(ImpactEntryPointHit {
                entry_point: cur.to_string(),
                entry_point_kind: ep_kind.clone(),
                snapshot: snapshot_label.to_string(),
                distance: dist,
                witness_path,
                witness_steps,
                declared_owners,
            });

            if hits.len() >= MAX_PATHS_PER_MODULE {
                truncated = true;
                break;
            }
        }

        if let Some(importers) = rev_adj.get(cur) {
            for &imp in importers {
                if visited.len() >= MAX_VISITED_NODES {
                    truncated = true;
                    break;
                }
                if visited.insert(imp) {
                    next_toward_target.insert(imp, cur);
                    queue.push_back((imp, dist + 1));
                }
            }
        }
        if truncated {
            break;
        }
    }

    hits.sort_by(|a, b| {
        a.distance
            .cmp(&b.distance)
            .then_with(|| a.entry_point.cmp(&b.entry_point))
            .then_with(|| a.witness_path.cmp(&b.witness_path))
    });

    (hits, truncated)
}

pub fn compute_blast_radius(
    base: &SnapshotGraph,
    head: &SnapshotGraph,
    module_changes: &[ModuleChange],
    removed_edges: &[DiffEdge],
    overall_completeness: &str,
    ownership: Option<&OwnershipSummary>,
) -> BlastRadiusReport {
    let mut changed_targets: BTreeMap<String, String> = BTreeMap::new();
    for mc in module_changes {
        changed_targets.insert(mc.id.clone(), mc.change.clone());
    }
    // Ensure modules losing an outgoing or incoming dependency in removed_edges are also tracked
    let mut base_only_targets: BTreeSet<String> = BTreeSet::new();
    for re in removed_edges {
        base_only_targets.insert(re.from.clone());
        base_only_targets.insert(re.to.clone());
        changed_targets
            .entry(re.to.clone())
            .or_insert_with(|| "removed_dependency_target".to_string());
    }

    let mut impacts = Vec::new();
    let mut truncated_any = false;

    for (mod_id, change_kind) in &changed_targets {
        let mut combined_hits = Vec::new();
        let mut scopes = Vec::new();
        let mut mod_truncated = false;

        if change_kind != "removed" {
            let (head_hits, trunc) = reverse_bfs_impact(mod_id, head, "head", ownership);
            if !head_hits.is_empty() {
                scopes.push("head".to_string());
            }
            combined_hits.extend(head_hits);
            mod_truncated |= trunc;
        }

        if change_kind == "removed" || base_only_targets.contains(mod_id) {
            let (base_hits, trunc) = reverse_bfs_impact(mod_id, base, "base", ownership);
            if !base_hits.is_empty() {
                scopes.push("base".to_string());
            }
            for hit in base_hits {
                // Keep base-only impact distinct when identical path wasn't already found in head
                let dup_in_head = combined_hits
                    .iter()
                    .any(|h| h.snapshot == "head" && h.entry_point == hit.entry_point && h.witness_path == hit.witness_path);
                if !dup_in_head {
                    combined_hits.push(hit);
                }
            }
            mod_truncated |= trunc;
        }

        combined_hits.sort_by(|a, b| {
            a.distance
                .cmp(&b.distance)
                .then_with(|| a.snapshot.cmp(&b.snapshot))
                .then_with(|| a.entry_point.cmp(&b.entry_point))
                .then_with(|| a.witness_path.cmp(&b.witness_path))
        });
        if combined_hits.len() > MAX_PATHS_PER_MODULE {
            combined_hits.truncate(MAX_PATHS_PER_MODULE);
            mod_truncated = true;
        }
        truncated_any |= mod_truncated;

        impacts.push(ModuleBlastRadius {
            changed_module: mod_id.clone(),
            change_kind: change_kind.clone(),
            snapshot_scopes: scopes,
            impacted_entry_points: combined_hits,
            truncated: mod_truncated,
        });
    }

    BlastRadiusReport {
        label: "Potential static impact (import-graph reachability; runtime execution not observed)"
            .to_string(),
        completeness: overall_completeness.to_string(),
        unresolved_count: head.stats.unresolved_count,
        dynamic_count: head.stats.dynamic_count,
        max_visited_limit: MAX_VISITED_NODES as u32,
        max_paths_per_module: MAX_PATHS_PER_MODULE as u32,
        truncated_any,
        impacts,
    }
}
