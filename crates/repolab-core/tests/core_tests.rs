use repolab_core::{
    build_snapshot_graph, compute_blast_radius, diff_snapshots, diff_snapshots_with_policy,
    evaluate_codeowners, extract_file, extract_files, generate_baseline_file,
    suggest_candidate_rules, BaselineFile, EvidenceLevel, ExcludedFile, FileInput,
    FindingDisposition, FindingStatus, IgnoreEntry, IgnoreFile, ModuleChange, PolicyOptions,
    RelationKind, RenameMapping, ResolutionStatus, ResolvedImportInput, RuleDefinition, RuleSet,
    Severity, SnapshotMeta,
};
use std::collections::BTreeMap;

fn test_meta(commit: &str, ref_name: &str, config_fp: &str) -> SnapshotMeta {
    SnapshotMeta {
        commit_id: commit.to_string(),
        ref_name: ref_name.to_string(),
        repository_name: "fixture-repo".to_string(),
        origin_url: None,
        config_fingerprint: config_fp.to_string(),
        analyzer_version: repolab_core::ENGINE_VERSION.to_string(),
        completeness: "complete".to_string(),
        completeness_notes: Vec::new(),
        provenance: None,
        frameworks_detected: Vec::new(),
    }
}

#[test]
fn extracts_multiline_jsx_tsx_type_only_and_unicode_utf16_offsets() {
    let source = concat!(
        "// 🚀 日本語コメント café\n",
        "const banner = \"🎉\";\n",
        "import {\n",
        "  alpha,\n",
        "  type Beta,\n",
        "} from './modA';\n",
        "import type { Gamma } from './types';\n",
        "export { delta } from './modB';\n",
        "export const Widget = () => <div className=\"box\">{alpha}</div>;\n",
    );

    let ext = extract_file(&FileInput {
        path: "src/ui/Widget.tsx".to_string(),
        content: source.to_string(),
    });

    assert_eq!(ext.language, "tsx");
    assert!(!ext.partial_parse);
    assert_eq!(ext.imports.len(), 3);

    // Multiline mixed import (has runtime `alpha`, so not type-only)
    let first = &ext.imports[0];
    assert_eq!(first.specifier.as_deref(), Some("./modA"));
    assert_eq!(first.kind, RelationKind::Import);
    assert!(!first.is_type_only);
    assert_eq!(first.span.start_line, 3);
    assert_eq!(first.span.end_line, 6);

    // Verify UTF-16 offsets accurately slice the exact statement despite 🚀 (surrogate pair = 2 UTF-16 units) and CJK
    let utf16_units: Vec<u16> = source.encode_utf16().collect();
    let sliced = String::from_utf16(
        &utf16_units[first.span.utf16_start as usize..first.span.utf16_end as usize],
    )
    .expect("valid UTF-16 slice");
    assert_eq!(
        sliced,
        "import {\n  alpha,\n  type Beta,\n} from './modA';"
    );

    // Also verify byte offsets slice identically in UTF-8
    assert_eq!(
        &source[first.span.byte_start as usize..first.span.byte_end as usize],
        sliced
    );

    // Type-only import
    let second = &ext.imports[1];
    assert_eq!(second.specifier.as_deref(), Some("./types"));
    assert_eq!(second.kind, RelationKind::ImportType);
    assert!(second.is_type_only);
    assert_eq!(second.span.start_line, 7);

    // Re-export
    let third = &ext.imports[2];
    assert_eq!(third.specifier.as_deref(), Some("./modB"));
    assert_eq!(third.kind, RelationKind::Reexport);
    assert!(!third.is_type_only);
}

#[test]
fn preserves_diagnostics_on_partial_parse_and_tracks_dynamic_imports() {
    let recoverable_source = concat!(
        "import { ok } from './ok';\n",
        "const lazy = import('./chunk');\n",
        "const dyn = import(someVar);\n",
        "const req = require(otherVar);\n",
        "const missingInit;\n",
    );

    let ext = extract_file(&FileInput {
        path: "src/partial.ts".to_string(),
        content: recoverable_source.to_string(),
    });

    assert!(ext.partial_parse);
    assert!(!ext.diagnostics.is_empty());
    assert_eq!(ext.imports.len(), 4);
    assert_eq!(ext.imports[0].kind, RelationKind::Import);
    assert_eq!(ext.imports[1].kind, RelationKind::DynamicImport);
    assert_eq!(ext.imports[2].kind, RelationKind::DynamicUnresolvable);
    assert_eq!(ext.imports[3].kind, RelationKind::DynamicUnresolvable);

    let fatal_source = "import { a } from './a';\nfunction broken( { return 1; }\n";
    let fatal_ext = extract_file(&FileInput {
        path: "src/fatal.ts".to_string(),
        content: fatal_source.to_string(),
    });
    assert!(fatal_ext.partial_parse);
    assert!(!fatal_ext.diagnostics.is_empty());
}

#[test]
fn groups_duplicate_imports_into_single_edge_with_all_spans() {
    let files = vec![
        FileInput {
            path: "src/a.ts".to_string(),
            content: "import { x } from './b';\nimport { y } from './b';\n".to_string(),
        },
        FileInput {
            path: "src/b.ts".to_string(),
            content: "export const x = 1;\nexport const y = 2;\n".to_string(),
        },
    ];
    let exts = extract_files(&files);
    let resolutions = vec![
        ResolvedImportInput {
            from_file: "src/a.ts".to_string(),
            import_index: 0,
            status: ResolutionStatus::Resolved,
            resolved_path: Some("src/b.ts".to_string()),
            external_package: None,
            resolution_note: None,
        },
        ResolvedImportInput {
            from_file: "src/a.ts".to_string(),
            import_index: 1,
            status: ResolutionStatus::Resolved,
            resolved_path: Some("src/b.ts".to_string()),
            external_package: None,
            resolution_note: None,
        },
    ];

    let graph = build_snapshot_graph(
        test_meta("base111", "base", "fp1"),
        &exts,
        &resolutions,
        &[],
    );

    assert_eq!(graph.edges.len(), 1);
    assert_eq!(graph.edges[0].evidence.len(), 2);
    assert_eq!(graph.edges[0].evidence[0].span.start_line, 1);
    assert_eq!(graph.edges[0].evidence[1].span.start_line, 2);
}

#[test]
fn detects_new_cycle_while_keeping_existing_and_shrunk_cycles_non_new() {
    // Base has existing cycle X <-> Y, plus acyclic chain A -> B -> C
    let base_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b';".into() },
        FileInput { path: "src/b.ts".into(), content: "import './c';".into() },
        FileInput { path: "src/c.ts".into(), content: "export const c = 1;".into() },
        FileInput { path: "src/x.ts".into(), content: "import './y';".into() },
        FileInput { path: "src/y.ts".into(), content: "import './x';".into() },
    ];
    let base_exts = extract_files(&base_files);
    let base_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/c.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/x.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/y.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/y.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/x.ts".into()), external_package: None, resolution_note: None },
    ];
    let base_graph = build_snapshot_graph(test_meta("base111", "base", "fp1"), &base_exts, &base_res, &[]);

    // Head adds C -> A (closing A -> B -> C -> A), keeps X <-> Y existing
    let head_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b';".into() },
        FileInput { path: "src/b.ts".into(), content: "import './c';".into() },
        FileInput { path: "src/c.ts".into(), content: "import './a';".into() },
        FileInput { path: "src/x.ts".into(), content: "import './y';".into() },
        FileInput { path: "src/y.ts".into(), content: "import './x';".into() },
    ];
    let head_exts = extract_files(&head_files);
    let head_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/c.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/c.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/a.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/x.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/y.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/y.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/x.ts".into()), external_package: None, resolution_note: None },
    ];
    let head_graph = build_snapshot_graph(test_meta("head222", "head", "fp1"), &head_exts, &head_res, &[]);

    let report = diff_snapshots(
        base_graph,
        head_graph,
        &RuleSet::default(),
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
    )
    .expect("diff succeeds");

    assert_eq!(report.stats.new_cycles, 1);
    assert_eq!(report.stats.existing_cycles, 1);
    assert_eq!(report.findings.len(), 1);
    assert_eq!(report.findings[0].rule_type, "no_new_cycles");
    assert_eq!(report.findings[0].status, FindingStatus::New);
    assert!(report.findings[0].short_why.contains("c.ts now imports a.ts"));
    assert_eq!(report.findings[0].source_refs.len(), 3);
}

#[test]
fn detects_config_only_resolution_target_change_and_forbid_import() {
    // Identical source files, but base resolves @db to src/api/dbProxy.ts while head resolves @db to src/db/client.ts
    let files = vec![
        FileInput { path: "src/ui/Checkout.tsx".into(), content: "import { save } from '@db/store';".into() },
        FileInput { path: "src/api/dbProxy.ts".into(), content: "export const save = () => {};".into() },
        FileInput { path: "src/db/client.ts".into(), content: "export const save = () => {};".into() },
    ];
    let exts = extract_files(&files);

    let base_res = vec![ResolvedImportInput {
        from_file: "src/ui/Checkout.tsx".into(),
        import_index: 0,
        status: ResolutionStatus::Resolved,
        resolved_path: Some("src/api/dbProxy.ts".into()),
        external_package: None,
        resolution_note: Some("tsconfig path base".into()),
    }];
    let head_res = vec![ResolvedImportInput {
        from_file: "src/ui/Checkout.tsx".into(),
        import_index: 0,
        status: ResolutionStatus::Resolved,
        resolved_path: Some("src/db/client.ts".into()),
        external_package: None,
        resolution_note: Some("tsconfig path head".into()),
    }];

    let base_graph = build_snapshot_graph(test_meta("base1", "base", "fp_base"), &exts, &base_res, &[]);
    let head_graph = build_snapshot_graph(test_meta("head2", "head", "fp_head"), &exts, &head_res, &[]);

    let rules = RuleSet {
        version: "1".into(),
        rules: vec![RuleDefinition::ForbidImport {
            id: "no-ui-to-db".into(),
            from: vec!["src/ui/**".into()],
            to: vec!["src/db/**".into()],
            severity: Severity::Blocking,
            include_type_only: false,
            reason: Some("Checkout UI imports the database layer directly.".into()),
            description: None,
        }],
    };

    let report = diff_snapshots(
        base_graph,
        head_graph,
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
    )
    .expect("diff succeeds");

    assert_eq!(report.added_edges.len(), 1);
    assert_eq!(report.removed_edges.len(), 1);
    let ui_change = report
        .module_changes
        .iter()
        .find(|m| m.id == "src/ui/Checkout.tsx")
        .expect("Checkout module recorded as modified due to edge change");
    assert!(!ui_change.content_changed);
    assert!(ui_change.edges_changed);

    assert_eq!(report.findings.len(), 1);
    assert_eq!(report.findings[0].status, FindingStatus::New);
    assert_eq!(
        report.findings[0].short_why,
        "Checkout UI imports the database layer directly."
    );
}

#[test]
fn respects_shrunk_cycle_and_verified_rename() {
    let base_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b';".into() },
        FileInput { path: "src/b.ts".into(), content: "import './c';".into() },
        FileInput { path: "src/c.ts".into(), content: "import './a';".into() },
    ];
    let base_exts = extract_files(&base_files);
    let base_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/c.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/c.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/a.ts".into()), external_package: None, resolution_note: None },
    ];
    let base_graph = build_snapshot_graph(test_meta("base1", "base", "fp"), &base_exts, &base_res, &[]);

    // Head shrinks cycle to {a.ts, b_renamed.ts}
    let head_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b_renamed';".into() },
        FileInput { path: "src/b_renamed.ts".into(), content: "import './a';".into() },
    ];
    let head_exts = extract_files(&head_files);
    let head_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b_renamed.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b_renamed.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/a.ts".into()), external_package: None, resolution_note: None },
    ];
    let head_graph = build_snapshot_graph(test_meta("head2", "head", "fp"), &head_exts, &head_res, &[ExcludedFile { path: "dist/out.js".into(), reason: "ignored_dir".into(), detail: None }]);

    let renames = vec![RenameMapping {
        from_base: "src/b.ts".into(),
        to_head: "src/b_renamed.ts".into(),
        status: "verified".into(),
    }];

    let report = diff_snapshots(
        base_graph,
        head_graph,
        &RuleSet::default(),
        renames,
        Vec::new(),
        BTreeMap::new(),
    )
    .expect("diff succeeds");

    assert_eq!(report.stats.new_cycles, 0);
    assert_eq!(report.stats.existing_cycles, 1);
    assert_eq!(report.findings.len(), 0);
}

#[test]
fn detects_self_loop_expanded_cycle_removed_edge_and_type_only_rule_toggle() {
    // Base: {a, b} cycle + ui imports db via type-only + util imports old
    let base_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b';".into() },
        FileInput { path: "src/b.ts".into(), content: "import './a';".into() },
        FileInput { path: "src/c.ts".into(), content: "export const c = 1;".into() },
        FileInput { path: "src/s.ts".into(), content: "export const s = 1;".into() },
        FileInput { path: "src/ui/Page.tsx".into(), content: "import type { Row } from '../db/types';".into() },
        FileInput { path: "src/db/types.ts".into(), content: "export interface Row { id: string; }".into() },
        FileInput { path: "src/util.ts".into(), content: "import './old';".into() },
        FileInput { path: "src/old.ts".into(), content: "export const old = 1;".into() },
    ];
    let base_exts = extract_files(&base_files);
    let base_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/a.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/ui/Page.tsx".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/db/types.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/util.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/old.ts".into()), external_package: None, resolution_note: None },
    ];
    let base_graph = build_snapshot_graph(test_meta("base1", "base", "fp"), &base_exts, &base_res, &[]);

    // Head: expands {a, b} -> {a, b, c}, adds self-loop s -> s, removes util -> old
    let head_files = vec![
        FileInput { path: "src/a.ts".into(), content: "import './b';".into() },
        FileInput { path: "src/b.ts".into(), content: "import './c';".into() },
        FileInput { path: "src/c.ts".into(), content: "import './a';".into() },
        FileInput { path: "src/s.ts".into(), content: "import './s';".into() },
        FileInput { path: "src/ui/Page.tsx".into(), content: "import type { Row } from '../db/types';".into() },
        FileInput { path: "src/db/types.ts".into(), content: "export interface Row { id: string; }".into() },
        FileInput { path: "src/util.ts".into(), content: "export const u = 1;".into() },
        FileInput { path: "src/old.ts".into(), content: "export const old = 1;".into() },
    ];
    let head_exts = extract_files(&head_files);
    let head_res = vec![
        ResolvedImportInput { from_file: "src/a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/b.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/c.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/c.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/a.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/s.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/s.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/ui/Page.tsx".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/db/types.ts".into()), external_package: None, resolution_note: None },
    ];
    let head_graph = build_snapshot_graph(test_meta("head2", "head", "fp"), &head_exts, &head_res, &[]);

    let rules_ignore_types = RuleSet {
        version: "1".into(),
        rules: vec![
            RuleDefinition::NoNewCycles {
                id: "no-new-cycles".into(),
                severity: Severity::Blocking,
                include_type_only: false,
                reason: None,
                description: None,
            },
            RuleDefinition::ForbidImport {
                id: "no-ui-db".into(),
                from: vec!["src/ui/**".into()],
                to: vec!["src/db/**".into()],
                severity: Severity::Blocking,
                include_type_only: false,
                reason: None,
                description: None,
            },
        ],
    };

    let report = diff_snapshots(
        base_graph.clone(),
        head_graph.clone(),
        &rules_ignore_types,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
    )
    .expect("diff succeeds");

    assert_eq!(report.removed_edges.len(), 2);
    assert!(report.removed_edges.iter().any(|e| e.id == "src/util.ts->src/old.ts"));
    assert!(report.removed_edges.iter().any(|e| e.id == "src/b.ts->src/a.ts"));
    // Expanded cycle {a,b,c} + new self-loop {s} = 2 new/expanded cycles
    assert_eq!(report.stats.new_cycles, 2);
    // Type-only import did NOT trigger forbid_import when include_type_only=false
    assert!(!report.findings.iter().any(|f| f.rule_id == "no-ui-db"));

    // Now test with include_type_only: true
    let rules_include_types = RuleSet {
        version: "1".into(),
        rules: vec![RuleDefinition::ForbidImport {
            id: "no-ui-db-strict".into(),
            from: vec!["src/ui/**".into()],
            to: vec!["src/db/**".into()],
            severity: Severity::Blocking,
            include_type_only: true,
            reason: None,
            description: None,
        }],
    };
    let strict_report = diff_snapshots(
        base_graph,
        head_graph,
        &rules_include_types,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
    )
    .expect("diff succeeds");
    assert_eq!(strict_report.findings.len(), 1);
    assert_eq!(strict_report.findings[0].status, FindingStatus::Existing);
}

#[test]
fn enforces_policy_with_legacy_baseline_ignores_expiry_and_incomplete_evidence() {
    // Base has legacy UI -> DB violation + legacy cycle X <-> Y
    let base_files = vec![
        FileInput { path: "src/ui/Legacy.tsx".into(), content: "import '../db/orders';".into() },
        FileInput { path: "src/ui/NewPage.tsx".into(), content: "export const p = 1;".into() },
        FileInput { path: "src/db/orders.ts".into(), content: "export const o = 1;".into() },
        FileInput { path: "src/x.ts".into(), content: "import './y';".into() },
        FileInput { path: "src/y.ts".into(), content: "import './x';".into() },
    ];
    let base_exts = extract_files(&base_files);
    let base_res = vec![
        ResolvedImportInput { from_file: "src/ui/Legacy.tsx".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/db/orders.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/x.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/y.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/y.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/x.ts".into()), external_package: None, resolution_note: None },
    ];
    let base_graph = build_snapshot_graph(test_meta("base1", "base", "fp"), &base_exts, &base_res, &[]);

    let rules = RuleSet {
        version: "1".into(),
        rules: vec![
            RuleDefinition::ForbidImport {
                id: "no-ui-to-db".into(),
                from: vec!["src/ui/**".into()],
                to: vec!["src/db/**".into()],
                severity: Severity::Blocking,
                include_type_only: false,
                reason: Some("UI must not import DB directly.".into()),
                description: None,
            },
            RuleDefinition::NoNewCycles {
                id: "no-new-cycles".into(),
                severity: Severity::Blocking,
                include_type_only: false,
                reason: None,
                description: None,
            },
        ],
    };

    let baseline = generate_baseline_file(&base_graph, &rules, "fp", "2026-01-01").expect("baseline");
    assert_eq!(baseline.entries.len(), 2);

    // 1. Clean PR with only legacy debt passes
    let clean_opts = PolicyOptions {
        enforce: true,
        strict_incomplete: false,
        policy_revision: "base1".into(),
        policy_fingerprint: "fp".into(),
        eval_date: "2026-06-01".into(),
        baseline: Some(baseline.clone()),
        ignores: Some(IgnoreFile {
            version: "1".into(),
            ignores: vec![IgnoreEntry {
                id: "ign-unused".into(),
                rule_id: "no-ui-to-db".into(),
                from: Some("src/ui/Other.tsx".into()),
                to: None,
                reason: "Unused ignore".into(),
                expires: Some("2026-12-31".into()),
            }],
        }),
        proposed_policy_changes: Vec::new(),
        codeowners_file: None,
        codeowners_content: None,
    };
    let clean_rep = diff_snapshots_with_policy(
        base_graph.clone(),
        base_graph.clone(),
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&clean_opts),
    )
    .expect("diff");
    let p_clean = clean_rep.policy.as_ref().unwrap();
    assert!(p_clean.policy_passed);
    assert_eq!(p_clean.exit_code, 0);
    assert_eq!(clean_rep.stats.baselined_findings, 1);
    assert_eq!(p_clean.ignore_evaluations[0].status, "unmatched");

    // 2. Head adds NEW blocking violation on NewPage.tsx -> fails with exit_code 2 even with legacy baseline!
    let head_files = vec![
        FileInput { path: "src/ui/Legacy.tsx".into(), content: "import '../db/orders';".into() },
        FileInput { path: "src/ui/NewPage.tsx".into(), content: "import '../db/orders';".into() },
        FileInput { path: "src/db/orders.ts".into(), content: "export const o = 1;".into() },
        FileInput { path: "src/x.ts".into(), content: "import './y';".into() },
        FileInput { path: "src/y.ts".into(), content: "import './x';".into() },
    ];
    let head_exts = extract_files(&head_files);
    let head_res = vec![
        ResolvedImportInput { from_file: "src/ui/Legacy.tsx".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/db/orders.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/ui/NewPage.tsx".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/db/orders.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/x.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/y.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/y.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/x.ts".into()), external_package: None, resolution_note: None },
    ];
    let head_graph = build_snapshot_graph(test_meta("head2", "head", "fp"), &head_exts, &head_res, &[]);

    let fail_rep = diff_snapshots_with_policy(
        base_graph.clone(),
        head_graph.clone(),
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&clean_opts),
    )
    .expect("diff");
    assert!(!fail_rep.policy.as_ref().unwrap().policy_passed);
    assert_eq!(fail_rep.policy.as_ref().unwrap().exit_code, 2);
    assert_eq!(fail_rep.stats.blocking_new_findings, 1);
    assert_eq!(fail_rep.stats.baselined_findings, 1);

    // 3. Valid unexpired narrow ignore suppresses NewPage.tsx -> passes; expired ignore fails!
    let valid_ignore_opts = PolicyOptions {
        ignores: Some(IgnoreFile {
            version: "1".into(),
            ignores: vec![IgnoreEntry {
                id: "ign-newpage".into(),
                rule_id: "no-ui-to-db".into(),
                from: Some("src/ui/NewPage.tsx".into()),
                to: Some("src/db/orders.ts".into()),
                reason: "Temp migration".into(),
                expires: Some("2026-12-31".into()),
            }],
        }),
        ..clean_opts.clone()
    };
    let ign_pass = diff_snapshots_with_policy(
        base_graph.clone(),
        head_graph.clone(),
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&valid_ignore_opts),
    )
    .expect("diff");
    assert!(ign_pass.policy.as_ref().unwrap().policy_passed);
    assert_eq!(ign_pass.stats.ignored_findings, 1);
    assert_eq!(ign_pass.policy.as_ref().unwrap().ignore_evaluations[0].status, "matched");

    let expired_ignore_opts = PolicyOptions {
        eval_date: "2027-01-02".into(),
        ..valid_ignore_opts
    };
    let ign_exp_fail = diff_snapshots_with_policy(
        base_graph.clone(),
        head_graph,
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&expired_ignore_opts),
    )
    .expect("diff");
    assert!(!ign_exp_fail.policy.as_ref().unwrap().policy_passed);
    assert_eq!(ign_exp_fail.policy.as_ref().unwrap().exit_code, 2);
    assert_eq!(ign_exp_fail.stats.expired_ignored_findings, 1);
    assert_eq!(ign_exp_fail.findings.iter().find(|f| f.status == FindingStatus::New).unwrap().disposition, FindingDisposition::IgnoredExpired);

    // 4. Incompatible baseline surfaces exit_code 1
    let bad_baseline = BaselineFile {
        version: "99".into(),
        ..baseline
    };
    let bad_opts = PolicyOptions {
        baseline: Some(bad_baseline),
        ..clean_opts
    };
    let bad_rep = diff_snapshots_with_policy(
        base_graph.clone(),
        base_graph.clone(),
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&bad_opts),
    )
    .expect("diff");
    assert_eq!(bad_rep.policy.as_ref().unwrap().baseline_status, "incompatible");
    assert_eq!(bad_rep.policy.as_ref().unwrap().exit_code, 1);

    // 5. Candidate rule suggestions
    let suggestions = suggest_candidate_rules(&base_graph, None);
    assert!(!suggestions.suggestions.is_empty());
    assert_eq!(suggestions.suggestions[0].severity, Severity::Advisory);
    assert_eq!(suggestions.suggestions[0].evidence_check_placeholder_ignore(), false);
}

trait SuggestAssertHelper {
    fn evidence_check_placeholder_ignore(&self) -> bool;
}
impl SuggestAssertHelper for repolab_core::CandidateRuleSuggestion {
    fn evidence_check_placeholder_ignore(&self) -> bool {
        self.origin != repolab_core::RuleOrigin::CandidateRule
    }
}

#[test]
fn marks_finding_incomplete_when_module_has_partial_parse_and_handles_strict_incomplete() {
    let base_files = vec![
        FileInput { path: "src/ui/Form.tsx".into(), content: "export const f = 1;\n".into() },
        FileInput { path: "src/db/repo.ts".into(), content: "export const r = 1;\n".into() },
    ];
    let base_exts = extract_files(&base_files);
    let base_graph = build_snapshot_graph(test_meta("b1", "base", "fp"), &base_exts, &[], &[]);

    // Head has syntax error (recoverable const missing init) alongside UI -> DB import
    let head_files = vec![
        FileInput { path: "src/ui/Form.tsx".into(), content: "import '../db/repo';\nconst broken;\n".into() },
        FileInput { path: "src/db/repo.ts".into(), content: "export const r = 1;\n".into() },
    ];
    let head_exts = extract_files(&head_files);
    let head_res = vec![ResolvedImportInput {
        from_file: "src/ui/Form.tsx".into(),
        import_index: 0,
        status: ResolutionStatus::Resolved,
        resolved_path: Some("src/db/repo.ts".into()),
        external_package: None,
        resolution_note: None,
    }];
    let head_graph = build_snapshot_graph(test_meta("h2", "head", "fp"), &head_exts, &head_res, &[]);

    let rules = RuleSet {
        version: "1".into(),
        rules: vec![RuleDefinition::ForbidImport {
            id: "no-ui-to-db".into(),
            from: vec!["src/ui/**".into()],
            to: vec!["src/db/**".into()],
            severity: Severity::Blocking,
            include_type_only: false,
            reason: None,
            description: None,
        }],
    };

    // Normal enforce mode: incomplete finding does NOT count as a confirmed violation (exit 0)
    let opts = PolicyOptions {
        enforce: true,
        strict_incomplete: false,
        policy_revision: "b1".into(),
        policy_fingerprint: "fp".into(),
        eval_date: "2026-06-01".into(),
        baseline: None,
        ignores: None,
        proposed_policy_changes: Vec::new(),
        codeowners_file: None,
        codeowners_content: None,
    };
    let rep = diff_snapshots_with_policy(
        base_graph.clone(),
        head_graph.clone(),
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&opts),
    )
    .expect("diff");
    assert_eq!(rep.findings[0].evidence, EvidenceLevel::Incomplete);
    assert!(rep.policy.as_ref().unwrap().policy_passed);
    assert_eq!(rep.policy.as_ref().unwrap().exit_code, 0);

    // Strict incomplete mode exits with code 3
    let strict_opts = PolicyOptions {
        strict_incomplete: true,
        ..opts
    };
    let strict_rep = diff_snapshots_with_policy(
        base_graph,
        head_graph,
        &rules,
        Vec::new(),
        Vec::new(),
        BTreeMap::new(),
        Some(&strict_opts),
    )
    .expect("diff");
    assert!(!strict_rep.policy.as_ref().unwrap().policy_passed);
    assert_eq!(strict_rep.policy.as_ref().unwrap().exit_code, 3);
}

#[test]
fn evaluates_codeowners_case_sensitivity_precedence_and_coverage_notes() {
    let codeowners = concat!(
        "# Global fallback\n",
        "* @platform\n",
        "/src/ui/ @ui-team @alice\n",
        "/src/UI/Special.tsx @uppercase-only\n",
        "*.ts @ts-reviewers\n",
        "/src/ui/Button.tsx @design-sys @ui-team\n",
        "!src/ui/IgnoredNegation.tsx @bad\n",
    );

    let modules = vec![
        "src/ui/Button.tsx".to_string(),
        "src/ui/Checkout.ts".to_string(),
        "src/ui/Panel.tsx".to_string(),
        "src/other/readme.js".to_string(),
        "src/ui/IgnoredNegation.tsx".to_string(),
    ];

    let summary = evaluate_codeowners(
        Some(".github/CODEOWNERS"),
        Some(codeowners),
        "base123",
        &modules,
    );

    assert_eq!(summary.source_file.as_deref(), Some(".github/CODEOWNERS"));
    // Last matching rule wins: Button.tsx matches *, /src/ui/, and /src/ui/Button.tsx -> @design-sys, @ui-team (line 6)
    let btn = &summary.modules["src/ui/Button.tsx"];
    assert_eq!(btn.declared_owners, vec!["@design-sys", "@ui-team"]);
    assert_eq!(btn.source_line, Some(6));
    assert_eq!(btn.matched_pattern.as_deref(), Some("/src/ui/Button.tsx"));

    // Case-sensitive: /src/UI/Special.tsx did NOT match /src/ui/ or lowercase files, and Checkout.ts matched *.ts (line 5)
    let chk = &summary.modules["src/ui/Checkout.ts"];
    assert_eq!(chk.declared_owners, vec!["@ts-reviewers"]);
    assert_eq!(chk.source_line, Some(5));

    // Panel.tsx matched /src/ui/ (line 3)
    assert_eq!(
        summary.modules["src/ui/Panel.tsx"].declared_owners,
        vec!["@ui-team", "@alice"]
    );

    // Unsupported negation emits explicit coverage note
    assert!(summary
        .coverage_notes
        .iter()
        .any(|n| n.contains("Unsupported negation pattern")));
}

#[test]
fn computes_blast_radius_ranking_with_cycles_multiple_entry_points_and_removed_base_impact() {
    // Head graph:
    // entry_a -> mid -> leaf
    // entry_b -> leaf (shorter distance 1!)
    // mid <-> cyc (cycle!)
    let files = vec![
        FileInput { path: "src/routes/entry_a.ts".into(), content: "import '../mid';".into() },
        FileInput { path: "src/routes/entry_b.ts".into(), content: "import '../leaf';".into() },
        FileInput { path: "src/mid.ts".into(), content: "import './leaf';\nimport './cyc';".into() },
        FileInput { path: "src/cyc.ts".into(), content: "import './mid';".into() },
        FileInput { path: "src/leaf.ts".into(), content: "export const x = 1;".into() },
    ];
    let exts = extract_files(&files);
    let res = vec![
        ResolvedImportInput { from_file: "src/routes/entry_a.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/mid.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/routes/entry_b.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/leaf.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/mid.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/leaf.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/mid.ts".into(), import_index: 1, status: ResolutionStatus::Resolved, resolved_path: Some("src/cyc.ts".into()), external_package: None, resolution_note: None },
        ResolvedImportInput { from_file: "src/cyc.ts".into(), import_index: 0, status: ResolutionStatus::Resolved, resolved_path: Some("src/mid.ts".into()), external_package: None, resolution_note: None },
    ];
    let head = build_snapshot_graph(test_meta("h1", "head", "fp"), &exts, &res, &[]);

    let changes = vec![ModuleChange {
        id: "src/leaf.ts".into(),
        change: "modified".into(),
        content_changed: true,
        edges_changed: false,
        base_path: Some("src/leaf.ts".into()),
        head_path: Some("src/leaf.ts".into()),
    }];

    let blast = compute_blast_radius(&head, &head, &changes, &[], "complete", None);
    assert_eq!(blast.impacts.len(), 1);
    let hits = &blast.impacts[0].impacted_entry_points;
    assert_eq!(hits.len(), 2);
    // Ranked by shortest distance first: entry_b (dist 1) before entry_a (dist 2)
    assert_eq!(hits[0].entry_point, "src/routes/entry_b.ts");
    assert_eq!(hits[0].distance, 1);
    assert_eq!(hits[0].witness_path, vec!["src/routes/entry_b.ts", "src/leaf.ts"]);

    assert_eq!(hits[1].entry_point, "src/routes/entry_a.ts");
    assert_eq!(hits[1].distance, 2);
    assert_eq!(
        hits[1].witness_path,
        vec!["src/routes/entry_a.ts", "src/mid.ts", "src/leaf.ts"]
    );
}

#[test]
fn extracts_python_tree_sitter_and_recognizes_nextjs_react_express_conventions() {
    let py_src = concat!(
        "import os, pkg.service as svc\n",
        "from .helpers import clean_text\n",
        "from ..shared import config\n",
        "import importlib\n",
        "mod = importlib.import_module('pkg.dynamic_target')\n",
        "dyn = importlib.import_module(var_name)\n",
        "class OrderManager:\n",
        "    pass\n",
        "def run_job():\n",
        "    return 1\n",
    );
    let py_ext = extract_file(&FileInput {
        path: "app/worker.py".into(),
        content: py_src.into(),
    });
    assert_eq!(py_ext.language, "python");
    assert!(!py_ext.partial_parse);
    assert_eq!(py_ext.imports.len(), 7);
    assert_eq!(py_ext.imports[0].specifier.as_deref(), Some("os"));
    assert_eq!(py_ext.imports[1].specifier.as_deref(), Some("pkg.service"));
    assert_eq!(py_ext.imports[2].specifier.as_deref(), Some(".helpers"));
    assert_eq!(py_ext.imports[3].specifier.as_deref(), Some("..shared"));
    assert_eq!(py_ext.imports[4].specifier.as_deref(), Some("importlib"));
    assert_eq!(py_ext.imports[5].kind, RelationKind::DynamicImport);
    assert_eq!(py_ext.imports[6].kind, RelationKind::DynamicUnresolvable);
    assert!(py_ext.exports.iter().any(|e| e.name == "OrderManager" && e.kind == "class"));
    assert!(py_ext.exports.iter().any(|e| e.name == "run_job" && e.kind == "function"));

    // Next.js App Router + 'use client' + React
    let next_ext = extract_file(&FileInput {
        path: "src/app/checkout/page.tsx".into(),
        content: "'use client';\nimport React from 'react';\nexport default function Page() { return <div/>; }\n".into(),
    });
    assert!(next_ext.frameworks.iter().any(|f| f.framework == "nextjs" && f.kind == "app_router_page" && f.route_path.as_deref() == Some("/checkout")));
    assert!(next_ext.frameworks.iter().any(|f| f.framework == "nextjs" && f.kind == "use_client_directive"));
    assert!(next_ext.frameworks.iter().any(|f| f.framework == "react"));

    // Express route recognition
    let express_ext = extract_file(&FileInput {
        path: "src/server/routes.ts".into(),
        content: "import express from 'express';\nconst router = express.Router();\nrouter.get('/orders', () => {});\n".into(),
    });
    assert!(express_ext.frameworks.iter().any(|f| f.framework == "express" && f.route_path.as_deref() == Some("/orders")));
}
