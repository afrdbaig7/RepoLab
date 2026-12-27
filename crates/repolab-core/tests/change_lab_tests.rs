use repolab_core::change_lab::{ChangePlan, LabRequest, PlannedEdge, evaluate_change_lab};
use repolab_core::{
    FileInput, ResolutionStatus, ResolvedImportInput, SnapshotGraph, SnapshotMeta,
    build_snapshot_graph, extract_files,
};

fn fixture() -> SnapshotGraph {
    let inputs = [
        (
            "src/web.ts",
            "import { run } from './service'; export const web = run;",
        ),
        (
            "src/api.ts",
            "import { run } from './service'; export const api = run;",
        ),
        (
            "src/service.ts",
            "import { save } from './store'; export const run = save; export type Service = string;",
        ),
        ("src/store.ts", "export const save = () => true;"),
        (
            "src/types.ts",
            "import type { Service } from './service'; export type Alias = Service;",
        ),
        ("src/orphan.ts", "export const orphan = true;"),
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
    for ext in &extractions {
        for import in &ext.imports {
            resolutions.push(ResolvedImportInput {
                from_file: ext.path.clone(),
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
        "commitId":"fixture", "refName":"main", "repositoryName":"plan-fixture", "originUrl":null,
        "configFingerprint":"fixture-config", "analyzerVersion":"0.1.0", "completeness":"complete",
        "completenessNotes":[]
    }))
    .unwrap();
    build_snapshot_graph(meta, &extractions, &resolutions, &[])
}

fn request(plans: Vec<ChangePlan>) -> LabRequest {
    LabRequest {
        focus_file: "src/service.ts".into(),
        boundary_file: Some("src/store.ts".into()),
        include_type_only: false,
        plans,
    }
}
fn plan(name: &str) -> ChangePlan {
    ChangePlan {
        name: name.into(),
        rationale: String::new(),
        remove_edge_ids: vec![],
        add_edges: vec![],
    }
}

#[test]
fn compares_isolation_and_cycles_with_source_witnesses_without_mutation() {
    let snapshot = fixture();
    let before = serde_json::to_string(&snapshot).unwrap();
    let mut isolate = plan("Decouple storage");
    isolate.remove_edge_ids.push(
        snapshot
            .edges
            .iter()
            .find(|e| e.from == "src/service.ts" && e.to == "src/store.ts")
            .unwrap()
            .id
            .clone(),
    );
    let mut cycle = plan("Connect storage to web");
    cycle.add_edges.push(PlannedEdge {
        from: "src/store.ts".into(),
        to: "src/web.ts".into(),
    });
    let report = evaluate_change_lab(&snapshot, request(vec![isolate, cycle])).unwrap();
    assert_eq!(
        report.baseline.affected_files,
        vec!["src/api.ts", "src/web.ts"]
    );
    assert_eq!(
        report.baseline.isolation.as_ref().unwrap().status,
        "reachable"
    );
    assert_eq!(
        report.plans[0].outcome.isolation.as_ref().unwrap().status,
        "no_path_in_analyzed_graph"
    );
    assert_eq!(report.plans[1].introduced_cycle_groups.len(), 1);
    assert_eq!(report.plans[1].outcome.entry_point_count, 2); // web remains a candidate despite the added cycle
    let path = report.plans[1]
        .outcome
        .witnesses
        .iter()
        .find(|p| p.file == "src/store.ts")
        .unwrap();
    assert_eq!(path.steps[0].origin, "proposed");
    assert!(path.steps[0].span.is_none());
    assert!(path.steps[1].span.is_some());
    assert_eq!(
        report.baseline.entry_points[0].steps[0]
            .span
            .unwrap()
            .start_line,
        1
    );
    assert_eq!(before, serde_json::to_string(&snapshot).unwrap());
}

#[test]
fn counts_added_and_removed_callers_and_respects_type_only_edges() {
    let snapshot = fixture();
    let mut connect = plan("Add caller");
    connect.add_edges.push(PlannedEdge {
        from: "src/orphan.ts".into(),
        to: "src/service.ts".into(),
    });
    let mut disconnect = plan("Remove caller");
    disconnect.remove_edge_ids.push(
        snapshot
            .edges
            .iter()
            .find(|e| e.from == "src/api.ts")
            .unwrap()
            .id
            .clone(),
    );
    let report = evaluate_change_lab(&snapshot, request(vec![connect, disconnect])).unwrap();
    assert_eq!(report.plans[0].newly_affected_files, vec!["src/orphan.ts"]);
    assert_eq!(report.plans[1].no_longer_affected_files, vec!["src/api.ts"]);
    let mut with_types = request(vec![]);
    with_types.include_type_only = true;
    let report = evaluate_change_lab(&snapshot, with_types).unwrap();
    assert!(
        report
            .baseline
            .affected_files
            .contains(&"src/types.ts".into())
    );
}

#[test]
fn refuses_unknown_edits_and_marks_incomplete_absence_unknown() {
    let mut snapshot = fixture();
    let mut invalid = plan("Invalid");
    invalid.remove_edge_ids.push("unknown".into());
    assert!(evaluate_change_lab(&snapshot, request(vec![invalid])).is_err());
    let mut duplicate = plan("Duplicate");
    duplicate.add_edges.push(PlannedEdge {
        from: "src/web.ts".into(),
        to: "src/service.ts".into(),
    });
    assert!(evaluate_change_lab(&snapshot, request(vec![duplicate])).is_err());
    let mut req = request(vec![]);
    req.boundary_file = Some("src/orphan.ts".into());
    snapshot.meta.completeness = "partial".into();
    assert_eq!(
        evaluate_change_lab(&snapshot, req)
            .unwrap()
            .baseline
            .isolation
            .unwrap()
            .status,
        "unknown"
    );
}

#[test]
fn reports_resolved_cycles_and_stable_results_under_reordered_inputs() {
    let mut snapshot = fixture();
    let mut back_edge = snapshot.edges[0].clone();
    back_edge.id = "back-edge".into();
    back_edge.from = "src/store.ts".into();
    back_edge.to = "src/service.ts".into();
    snapshot.edges.push(back_edge);
    let mut fix = plan("Break cycle");
    fix.remove_edge_ids.push("back-edge".into());
    let req = request(vec![fix]);
    let first = evaluate_change_lab(&snapshot, req.clone()).unwrap();
    assert_eq!(first.baseline.cycle_groups.len(), 1);
    assert_eq!(first.plans[0].resolved_cycle_groups.len(), 1);
    snapshot.modules.reverse();
    snapshot.edges.reverse();
    let second = evaluate_change_lab(&snapshot, req).unwrap();
    assert_eq!(
        serde_json::to_value(first).unwrap(),
        serde_json::to_value(second).unwrap()
    );
}
