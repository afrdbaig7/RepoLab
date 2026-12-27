use crate::types::{GraphEdge, RelationKind, SnapshotGraph, SourceSpan};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkTask {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub objective: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RadarRequest {
    pub tasks: Vec<WorkTask>,
    #[serde(default)]
    pub include_type_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarStep {
    pub from: String,
    pub to: String,
    pub kinds: Vec<RelationKind>,
    pub span: Option<SourceSpan>,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarPath {
    pub task_id: String,
    pub files: Vec<String>,
    pub steps: Vec<RadarStep>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskImpact {
    pub task: WorkTask,
    pub consumer_count: usize,
    pub consumer_files: Vec<String>,
    pub entry_point_count: usize,
    pub entry_paths: Vec<RadarPath>,
    pub paths_truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPair {
    pub left_id: String,
    pub right_id: String,
    pub kind: String,
    pub explanation: String,
    pub shared_files: Vec<String>,
    pub common_consumer_count: usize,
    pub paths: Vec<RadarPath>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarReport {
    pub schema_version: String,
    pub commit_id: String,
    pub content_identity: Option<String>,
    pub analyzer_version: String,
    pub config_fingerprint: String,
    pub completeness: String,
    pub request: RadarRequest,
    pub tasks: Vec<TaskImpact>,
    pub pairs: Vec<TaskPair>,
    pub batches: Vec<Vec<String>>,
    pub notes: Vec<String>,
}

struct Reach {
    next: BTreeMap<String, String>,
    distance: BTreeMap<String, usize>,
}

fn reverse_walk(task: &WorkTask, adjacency: &BTreeMap<String, Vec<String>>) -> Reach {
    let mut next = BTreeMap::new();
    let mut distance = BTreeMap::new();
    let mut queue = VecDeque::new();
    for file in &task.files {
        next.insert(file.clone(), file.clone());
        distance.insert(file.clone(), 0);
        queue.push_back(file.clone());
    }
    while let Some(file) = queue.pop_front() {
        let d = distance[&file];
        for caller in adjacency.get(&file).into_iter().flatten() {
            if !next.contains_key(caller) {
                next.insert(caller.clone(), file.clone());
                distance.insert(caller.clone(), d + 1);
                queue.push_back(caller.clone());
            }
        }
    }
    Reach { next, distance }
}

fn path_to_task(
    task: &WorkTask,
    from: &str,
    reach: &Reach,
    edges: &BTreeMap<(&str, &str), &GraphEdge>,
) -> RadarPath {
    let mut file = from;
    let mut files = vec![file.to_string()];
    let mut steps = vec![];
    while reach.next[file] != file && files.len() < 64 {
        let target = reach.next[file].as_str();
        let edge = edges[&(file, target)];
        let evidence = edge.evidence.first();
        steps.push(RadarStep {
            from: file.into(),
            to: target.into(),
            kinds: edge.kinds.clone(),
            span: evidence.map(|ev| ev.span),
            snippet: evidence.map(|ev| ev.raw_snippet.clone()),
        });
        file = target;
        files.push(file.into());
    }
    RadarPath {
        task_id: task.id.clone(),
        files,
        steps,
        truncated: reach.next[file] != file,
    }
}

pub fn evaluate_work_radar(
    snapshot: &SnapshotGraph,
    mut request: RadarRequest,
) -> Result<RadarReport, String> {
    if snapshot.modules.len() > 2000 || snapshot.edges.len() > 20000 {
        return Err(
            "Work Radar supports up to 2,000 analyzed files and 20,000 dependencies.".into(),
        );
    }
    if request.tasks.is_empty() || request.tasks.len() > 12 {
        return Err("Add between one and twelve tasks.".into());
    }
    let modules: BTreeSet<_> = snapshot.modules.iter().map(|m| m.id.as_str()).collect();
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    for task in &mut request.tasks {
        task.name = task.name.trim().to_string();
        if task.id.is_empty()
            || task.id.len() > 40
            || !task
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            || !ids.insert(task.id.clone())
        {
            return Err(
                "Use unique task IDs with up to 40 letters, numbers, hyphens or underscores."
                    .into(),
            );
        }
        if task.name.is_empty() || task.name.len() > 80 || !names.insert(task.name.to_lowercase()) {
            return Err("Give each task a distinct name with 1 to 80 characters.".into());
        }
        if task.objective.len() > 4000 || task.files.is_empty() || task.files.len() > 12 {
            return Err(
                "Each task needs 1 to 12 edit files and an objective of at most 4,000 characters."
                    .into(),
            );
        }
        let original_len = task.files.len();
        task.files.sort();
        task.files.dedup();
        if task.files.len() != original_len
            || task
                .files
                .iter()
                .any(|file| !modules.contains(file.as_str()))
        {
            return Err(
                "Task edit scopes must contain distinct analyzed files in this snapshot.".into(),
            );
        }
    }
    request.tasks.sort_by(|a, b| a.id.cmp(&b.id));
    let selected_edges: Vec<_> = snapshot
        .edges
        .iter()
        .filter(|edge| request.include_type_only || !edge.is_type_only)
        .collect();
    let edge_lookup: BTreeMap<_, _> = selected_edges
        .iter()
        .map(|e| ((e.from.as_str(), e.to.as_str()), *e))
        .collect();
    let mut reverse: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut incoming = BTreeSet::new();
    for edge in &selected_edges {
        incoming.insert(edge.to.as_str());
        reverse
            .entry(edge.to.clone())
            .or_default()
            .push(edge.from.clone());
    }
    for values in reverse.values_mut() {
        values.sort();
        values.dedup();
    }
    let entries: BTreeSet<_> = snapshot
        .modules
        .iter()
        .filter(|module| {
            !incoming.contains(module.id.as_str())
                || module
                    .frameworks
                    .iter()
                    .any(|f| f.kind.contains("route") || f.kind.contains("page"))
        })
        .map(|m| m.id.as_str())
        .collect();
    let complete = snapshot.meta.completeness == "complete"
        && snapshot.unresolved.is_empty()
        && !snapshot.modules.iter().any(|m| m.partial_parse);
    let reaches: Vec<_> = request
        .tasks
        .iter()
        .map(|task| reverse_walk(task, &reverse))
        .collect();
    let tasks = request
        .tasks
        .iter()
        .zip(&reaches)
        .map(|(task, reach)| {
            let consumer_files: Vec<_> = reach
                .next
                .keys()
                .filter(|file| !task.files.contains(file))
                .cloned()
                .collect();
            let entry_files: Vec<_> = reach
                .next
                .keys()
                .filter(|file| entries.contains(file.as_str()))
                .collect();
            let entry_paths: Vec<_> = entry_files
                .iter()
                .take(50)
                .map(|file| path_to_task(task, file, reach, &edge_lookup))
                .collect();
            TaskImpact {
                task: task.clone(),
                consumer_count: consumer_files.len(),
                consumer_files,
                entry_point_count: entry_files.len(),
                paths_truncated: entry_files.len() > entry_paths.len()
                    || entry_paths.iter().any(|p| p.truncated),
                entry_paths,
            }
        })
        .collect();
    let mut pairs = Vec::new();
    let mut conflicts: BTreeMap<String, BTreeSet<String>> = request
        .tasks
        .iter()
        .map(|task| (task.id.clone(), BTreeSet::new()))
        .collect();
    for i in 0..request.tasks.len() {
        for j in i + 1..request.tasks.len() {
            let a = &request.tasks[i];
            let b = &request.tasks[j];
            let ra = &reaches[i];
            let rb = &reaches[j];
            let shared_files: Vec<_> = a
                .files
                .iter()
                .filter(|file| b.files.contains(file))
                .cloned()
                .collect();
            let common: Vec<_> = ra
                .next
                .keys()
                .filter(|file| rb.next.contains_key(*file))
                .collect();
            let mut paths = vec![];
            let (kind, explanation) = if !shared_files.is_empty() {
                (
                    "shared_file",
                    "Both tasks declare edits to the same file. Coordinate their source changes.",
                )
            } else {
                let mut directions: Vec<_> = a
                    .files
                    .iter()
                    .filter(|file| rb.next.contains_key(*file))
                    .map(|file| (rb.distance[file], file.as_str(), j))
                    .chain(
                        b.files
                            .iter()
                            .filter(|file| ra.next.contains_key(*file))
                            .map(|file| (ra.distance[file], file.as_str(), i)),
                    )
                    .collect();
                directions.sort();
                if let Some((_, file, task_index)) = directions.first() {
                    paths.push(path_to_task(
                        &request.tasks[*task_index],
                        file,
                        &reaches[*task_index],
                        &edge_lookup,
                    ));
                    (
                        "dependency_handoff",
                        "One task edits a file that depends on another task's edit scope. Coordinate the interface between them.",
                    )
                } else if !common.is_empty() {
                    let mut ranked = common.clone();
                    ranked.sort_by_key(|file| {
                        (
                            !entries.contains(file.as_str()),
                            ra.distance[*file] + rb.distance[*file],
                            file.as_str(),
                        )
                    });
                    let file = ranked[0];
                    paths.push(path_to_task(a, file, ra, &edge_lookup));
                    paths.push(path_to_task(b, file, rb, &edge_lookup));
                    if entries.contains(file.as_str()) {
                        (
                            "shared_entry_point",
                            "The same entry point candidate depends on both edit scopes. Review their behavior together.",
                        )
                    } else {
                        (
                            "shared_consumer",
                            "A common consumer depends on both edit scopes. Coordinate their integration.",
                        )
                    }
                } else if complete {
                    (
                        "no_modeled_overlap",
                        "No shared edit, dependency handoff or common consumer was found in the analyzed graph.",
                    )
                } else {
                    (
                        "unknown",
                        "No overlap was found, but incomplete analysis leaves this relationship inconclusive.",
                    )
                }
            };
            if kind != "no_modeled_overlap" {
                conflicts.get_mut(&a.id).unwrap().insert(b.id.clone());
                conflicts.get_mut(&b.id).unwrap().insert(a.id.clone());
            }
            pairs.push(TaskPair {
                left_id: a.id.clone(),
                right_id: b.id.clone(),
                kind: kind.into(),
                explanation: explanation.into(),
                shared_files,
                common_consumer_count: common.len(),
                paths,
            });
        }
    }
    // Greedy graph coloring separates modeled coordination pairs. These groups
    // are advisory batches, not execution order or a proof of safe parallel work.
    let mut order: Vec<_> = request.tasks.iter().map(|task| task.id.clone()).collect();
    order.sort_by_key(|id| (std::cmp::Reverse(conflicts[id].len()), id.clone()));
    let mut batches: Vec<Vec<String>> = vec![];
    for id in order {
        if let Some(batch) = batches
            .iter_mut()
            .find(|batch| batch.iter().all(|other| !conflicts[&id].contains(other)))
        {
            batch.push(id);
        } else {
            batches.push(vec![id]);
        }
    }
    for batch in &mut batches {
        batch.sort();
    }
    let mut notes = vec![
        "Results describe declared edit scopes and static dependency relationships, not actual Git merge conflicts or runtime failures.".into(),
        "Shared source files require coordination even when their planned line ranges could be disjoint.".into(),
        "Shared dependencies that neither task edits do not, by themselves, establish a coordination warning.".into(),
        "Suggested batches separate known coordination pairs. No-overlap pairs are only independent within the analyzed model.".into(),
        "Unknown pairs are separated in suggested batches. Batch order is not an implementation or merge order.".into(),
        "Entry points are framework or dependency-root candidates and can include test or utility files.".into(),
        "Paths show up to 64 files and each task shows up to 50 entry witnesses. Scope and consumer counts cover the bounded graph.".into(),
        "External calls, excluded code, dynamic behavior and unrecorded work are outside this model. No tasks, tests or agents are executed.".into(),
    ];
    if !complete {
        notes.push(
            "Analysis is incomplete. Missing modeled relationships cannot establish independence."
                .into(),
        );
    }
    Ok(RadarReport {
        schema_version: "repolab.work-radar.v1".into(),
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
        tasks,
        pairs,
        batches,
        notes,
    })
}
