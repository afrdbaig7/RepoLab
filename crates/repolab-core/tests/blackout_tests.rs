use repolab_core::blackout::{BlackoutReport, evaluate_blackout};
use repolab_core::{
    FileInput, ResolutionStatus, ResolvedImportInput, SnapshotGraph, build_snapshot_graph,
    extract_files,
};
use serde_json::{Value, json};

fn fixture() -> SnapshotGraph {
    let files: Vec<_> = [
        ("web", "import './left';\nimport './right';"),
        ("api", "import './left';"),
        ("left", "import './db'; export type L = number"),
        ("right", "import './db';"),
        ("db", "export const rows = []"),
        ("types", "import type {L} from './left';"),
        ("a", "import './b';"),
        ("b", "import './a';"),
    ]
    .iter()
    .map(|(name, code)| FileInput {
        path: format!("{name}.ts"),
        content: code.to_string(),
    })
    .collect();
    let parsed = extract_files(&files);
    let mut resolutions = vec![];
    for file in &parsed {
        for import in &file.imports {
            resolutions.push(ResolvedImportInput {
                from_file: file.path.clone(),
                import_index: import.index,
                status: ResolutionStatus::Resolved,
                resolved_path: Some(format!(
                    "{}.ts",
                    import.specifier.as_ref().unwrap().trim_start_matches("./")
                )),
                external_package: None,
                resolution_note: None,
            });
        }
    }
    let meta = serde_json::from_value(json!({
        "commitId":"blackout", "refName":"main", "repositoryName":"test", "originUrl":null,
        "configFingerprint":"config","analyzerVersion":"1","completeness":"complete","completenessNotes":[]
    })).unwrap();
    build_snapshot_graph(meta, &parsed, &resolutions, &[])
}
fn run(graph: &SnapshotGraph, value: Value) -> BlackoutReport {
    evaluate_blackout(graph, serde_json::from_value(value).unwrap()).unwrap()
}

#[test]
fn ranks_independent_fallbacks_without_credit_for_bypassed_paths() {
    let graph = fixture();
    let report = run(&graph, json!({"mode":"simulate","origin":"db.ts"}));
    let best = &report.fallbacks[0];
    assert_eq!(best.file, "left.ts");
    assert_eq!((best.saved_entries, best.saved_files), (1, 2));
    assert_eq!(best.span.unwrap().start_line, 1);
    assert_eq!(report.fallbacks.len(), 3);
    for option in &report.fallbacks {
        let after = run(
            &graph,
            json!({"mode":"simulate","origin":"db.ts","shield":option.file}),
        );
        assert_eq!(after.simulation.unwrap().saved.len(), option.saved_files);
        assert_eq!(after.fallbacks[0].file, best.file);
    }
}

#[test]
fn shields_preserve_alternate_paths_and_source_lines() {
    let g = fixture();
    let before = serde_json::to_value(&g).unwrap();
    let original = run(&g, json!({"mode":"simulate","origin":"db.ts"}))
        .simulation
        .unwrap();
    assert_eq!(original.wave.len(), 5);
    let web = original.wave.iter().find(|n| n.file == "web.ts").unwrap();
    assert_eq!(
        (web.hop, web.via.as_deref(), web.span.unwrap().start_line),
        (2, Some("left.ts"), 1)
    );
    let after = run(
        &g,
        json!({"mode":"simulate","origin":"db.ts","shield":"left.ts"}),
    )
    .simulation
    .unwrap();
    assert_eq!(after.saved, vec!["left.ts", "api.ts"]);
    let web = after.wave.iter().find(|n| n.file == "web.ts").unwrap();
    assert_eq!(
        (web.hop, web.via.as_deref(), web.span.unwrap().start_line),
        (2, Some("right.ts"), 2)
    );
    assert!(web.entry);
    assert_eq!(serde_json::to_value(&g).unwrap(), before);
}

#[test]
fn intersects_symptoms_and_suggests_a_balanced_discriminating_probe() {
    let mut g = fixture();
    let req = json!({"mode":"solve","affected":["api.ts","web.ts"]});
    let initial = run(&g, req.clone());
    let d = initial.diagnosis.as_ref().unwrap();
    assert_eq!(d.candidates, vec!["db.ts", "left.ts"]);
    let probe = d.next_probe.as_ref().unwrap();
    assert_eq!(
        (probe.file.as_str(), probe.if_affected, probe.if_clear),
        ("db.ts", 1, 1)
    );
    g.modules.reverse();
    g.edges.reverse();
    assert_eq!(
        serde_json::to_value(&initial).unwrap(),
        serde_json::to_value(run(&g, req)).unwrap()
    );
    let solved = run(
        &g,
        json!({"mode":"solve","affected":["web.ts","api.ts"],"clear":["right.ts"]}),
    );
    assert_eq!(solved.diagnosis.unwrap().candidates, vec!["left.ts"]);
    assert_eq!(solved.simulation.unwrap().origin, "left.ts");
    g.meta.completeness = "partial".into();
    let impossible = run(&g, json!({"mode":"solve","affected":["web.ts","types.ts"]}));
    assert!(impossible.incomplete);
    assert!(impossible.diagnosis.unwrap().candidates.is_empty());
    assert!(impossible.simulation.is_none());
}

#[test]
fn cycles_are_indistinguishable_and_equivalent_guesses_count() {
    let g = fixture();
    let open = run(&g, json!({"mode":"drill","seed":0}));
    let d = open.diagnosis.unwrap();
    assert_eq!(d.candidates, vec!["a.ts", "b.ts"]);
    assert!(d.next_probe.is_none());
    let result = run(&g, json!({"mode":"drill","seed":0,"guess":"b.ts"}));
    assert_eq!(result.verdict, Some("equivalent"));
    assert_eq!(result.simulation.unwrap().wave.len(), 2);
}

#[test]
fn a_mystery_can_be_solved_from_probes_without_receiving_the_origin() {
    let g = fixture();
    let mut probes = vec![];
    let start = run(&g, json!({"mode":"drill","seed":2}));
    assert!(start.simulation.is_none());
    assert!(start.diagnosis.unwrap().candidates.len() > 1);
    let miss = run(&g, json!({"mode":"drill","seed":2,"guess":"left.ts"}));
    assert_eq!(miss.verdict, Some("miss"));
    assert!(miss.simulation.is_none());
    for _ in 0..8 {
        let state = run(&g, json!({"mode":"drill","seed":2,"probes":probes}));
        let d = state.diagnosis.unwrap();
        if let Some(p) = d.next_probe {
            probes.push(p.file);
        } else {
            assert_eq!(d.candidates, vec!["db.ts"]);
            let result = run(
                &g,
                json!({"mode":"drill","seed":2,"probes":probes,"guess":d.candidates[0]}),
            );
            assert_eq!(result.verdict, Some("solved"));
            assert_eq!(result.simulation.unwrap().origin, "db.ts");
            return;
        }
    }
    panic!("Probe suggestions failed to converge");
}

#[test]
fn rejects_invalid_scopes_unknown_fields_duplicates_and_oversized_work() {
    let mut g = fixture();
    for req in [
        json!({"mode":"solve","affected":[]}),
        json!({"mode":"solve","affected":["a.ts"],"clear":["a.ts"]}),
        json!({"mode":"solve","affected":["a.ts"],"inspect":"api.ts"}),
        json!({"mode":"simulate","origin":"db.ts","shield":"types.ts"}),
        json!({"mode":"simulate","origin":"db.ts","shield":"db.ts"}),
        json!({"mode":"simulate","origin":"../outside"}),
        json!({"mode":"drill","seed":1,"probes":["db.ts","db.ts"]}),
        json!({"mode":"drill","seed":1,"probes":vec!["db.ts";65]}),
    ] {
        assert!(evaluate_blackout(&g, serde_json::from_value(req).unwrap()).is_err());
    }
    assert!(
        serde_json::from_value::<repolab_core::blackout::BlackoutRequest>(
            json!({"mode":"simulate","unknown":3})
        )
        .is_err()
    );
    g.edges.clear();
    assert!(
        evaluate_blackout(
            &g,
            serde_json::from_value(json!({"mode":"drill","seed":0})).unwrap()
        )
        .is_err()
    );
    g.modules.resize(2001, g.modules[0].clone());
    assert!(
        evaluate_blackout(
            &g,
            serde_json::from_value(json!({"mode":"simulate"})).unwrap()
        )
        .is_err()
    );
}
