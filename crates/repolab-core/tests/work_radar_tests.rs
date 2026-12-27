use repolab_core::work_radar::{RadarRequest, WorkTask, evaluate_work_radar};
use repolab_core::{
    FileInput, ResolutionStatus, ResolvedImportInput, SnapshotGraph, SnapshotMeta,
    build_snapshot_graph, extract_files,
};

fn fixture() -> SnapshotGraph {
    let inputs = [
        ("src/root.ts", "import './left'; import './right';"),
        (
            "src/left.ts",
            "import './shared'; export type Left = string;",
        ),
        ("src/right.ts", "import './shared';"),
        ("src/shared.ts", "export const value = 1;"),
        ("src/leafA.ts", "import './shared'; export type A = string;"),
        ("src/leafB.ts", "import './shared';"),
        (
            "src/types.ts",
            "import type { A } from './leafA'; export type B = A;",
        ),
        ("src/independent.ts", "export const independent = 1;"),
    ];
    let files: Vec<_> = inputs
        .iter()
        .map(|(path, content)| FileInput {
            path: path.to_string(),
            content: content.to_string(),
        })
        .collect();
    let extractions = extract_files(&files);
    let mut resolutions = vec![];
    for file in &extractions {
        for import in &file.imports {
            resolutions.push(ResolvedImportInput {
                from_file: file.path.clone(),
                import_index: import.index,
                status: ResolutionStatus::Resolved,
                resolved_path: Some(format!(
                    "src/{}.ts",
                    import.specifier.as_ref().unwrap().trim_start_matches("./")
                )),
                external_package: None,
                resolution_note: None,
            });
        }
    }
    let meta: SnapshotMeta = serde_json::from_value(serde_json::json!({
        "commitId":"fixture", "refName":"main", "repositoryName":"radar-fixture", "originUrl":null,
        "configFingerprint":"config", "analyzerVersion":"0.1.0", "completeness":"complete", "completenessNotes":[]
    })).unwrap();
    build_snapshot_graph(meta, &extractions, &resolutions, &[])
}
fn task(id: &str, file: &str) -> WorkTask {
    WorkTask {
        id: id.into(),
        name: id.into(),
        objective: String::new(),
        files: vec![file.into()],
    }
}
fn request(tasks: Vec<WorkTask>) -> RadarRequest {
    RadarRequest {
        tasks,
        include_type_only: false,
    }
}

#[test]
fn detects_shared_behavior_for_disjoint_files_and_retains_source_evidence() {
    let snapshot = fixture();
    let original = serde_json::to_value(&snapshot).unwrap();
    let result = evaluate_work_radar(
        &snapshot,
        request(vec![task("a", "src/left.ts"), task("b", "src/right.ts")]),
    )
    .unwrap();
    let pair = &result.pairs[0];
    assert_eq!(pair.kind, "shared_entry_point");
    assert!(pair.shared_files.is_empty());
    assert_eq!(pair.paths.len(), 2);
    assert_eq!(pair.paths[0].files, vec!["src/root.ts", "src/left.ts"]);
    assert_eq!(pair.paths[1].files, vec!["src/root.ts", "src/right.ts"]);
    assert_eq!(pair.paths[0].steps[0].span.unwrap().start_line, 1);
    assert_eq!(result.batches.len(), 2);
    assert_eq!(serde_json::to_value(&snapshot).unwrap(), original);
}
#[test]
fn distinguishes_shared_edits_dependency_handoffs_and_shared_untouched_dependencies() {
    let snapshot = fixture();
    let shared = evaluate_work_radar(
        &snapshot,
        request(vec![task("a", "src/left.ts"), task("b", "src/left.ts")]),
    )
    .unwrap();
    assert_eq!(shared.pairs[0].kind, "shared_file");
    assert_eq!(shared.pairs[0].shared_files, vec!["src/left.ts"]);
    let dependency = evaluate_work_radar(
        &snapshot,
        request(vec![task("a", "src/left.ts"), task("b", "src/shared.ts")]),
    )
    .unwrap();
    assert_eq!(dependency.pairs[0].kind, "dependency_handoff");
    assert_eq!(
        dependency.pairs[0].paths[0].files,
        vec!["src/left.ts", "src/shared.ts"]
    );
    let independent = evaluate_work_radar(
        &snapshot,
        request(vec![task("a", "src/leafA.ts"), task("b", "src/leafB.ts")]),
    )
    .unwrap();
    assert_eq!(independent.pairs[0].kind, "no_modeled_overlap");
    assert_eq!(independent.batches.len(), 1);
}
#[test]
fn batches_keep_known_coordination_pairs_apart_with_stable_results() {
    let mut snapshot = fixture();
    let req = request(vec![
        task("a", "src/left.ts"),
        task("b", "src/right.ts"),
        task("c", "src/independent.ts"),
    ]);
    let result = evaluate_work_radar(&snapshot, req.clone()).unwrap();
    assert_eq!(result.batches.len(), 2);
    assert!(result.batches.iter().any(|batch| batch.len() == 2));
    for pair in &result.pairs {
        if pair.kind != "no_modeled_overlap" {
            assert!(
                !result
                    .batches
                    .iter()
                    .any(|batch| batch.contains(&pair.left_id) && batch.contains(&pair.right_id))
            );
        }
    }
    snapshot.modules.reverse();
    snapshot.edges.reverse();
    let mut reordered = req;
    reordered.tasks.reverse();
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        serde_json::to_value(evaluate_work_radar(&snapshot, reordered).unwrap()).unwrap()
    );
}
#[test]
fn incomplete_absence_is_unknown_and_type_only_settings_change_relationships() {
    let mut snapshot = fixture();
    snapshot.meta.completeness = "partial".into();
    let unknown = evaluate_work_radar(
        &snapshot,
        request(vec![task("a", "src/leafA.ts"), task("b", "src/leafB.ts")]),
    )
    .unwrap();
    assert_eq!(unknown.pairs[0].kind, "unknown");
    assert_eq!(unknown.batches.len(), 2);
    snapshot.meta.completeness = "complete".into();
    let mut req = request(vec![task("a", "src/types.ts"), task("b", "src/leafA.ts")]);
    assert_eq!(
        evaluate_work_radar(&snapshot, req.clone()).unwrap().pairs[0].kind,
        "no_modeled_overlap"
    );
    req.include_type_only = true;
    assert_eq!(
        evaluate_work_radar(&snapshot, req).unwrap().pairs[0].kind,
        "dependency_handoff"
    );
}
#[test]
fn validates_declared_scope_and_supports_multiple_edit_files() {
    let snapshot = fixture();
    let mut req = request(vec![task("a", "src/left.ts"), task("a", "src/right.ts")]);
    assert!(evaluate_work_radar(&snapshot, req.clone()).is_err());
    req.tasks[1].id = "b".into();
    req.tasks[1].name = "b".into();
    req.tasks[0].files.push("src/right.ts".into());
    let result = evaluate_work_radar(&snapshot, req.clone()).unwrap();
    assert_eq!(result.pairs[0].kind, "shared_file");
    assert_eq!(result.tasks[0].entry_point_count, 1);
    req.tasks[0].files.push("../unknown.ts".into());
    assert!(evaluate_work_radar(&snapshot, req).is_err());
    assert!(evaluate_work_radar(&snapshot, request(vec![])).is_err());
}
