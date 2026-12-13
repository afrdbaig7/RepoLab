use crate::extract::{sha256_hex, LineIndex};
use crate::types::{
    ExportedSymbol, ExtractedImport, FileExtraction, FileInput, ParseDiagnostic, RelationKind,
};
use std::collections::BTreeSet;
use tree_sitter::{Node, Parser};

const MAX_AST_NODES_VISITED: usize = 200_000;

fn node_text<'a>(node: Node<'_>, source: &'a str) -> &'a str {
    source.get(node.start_byte()..node.end_byte()).unwrap_or("")
}

fn span_from_ts_node(line_index: &LineIndex, source: &str, node: Node<'_>) -> crate::types::SourceSpan {
    let start = node.start_byte() as u32;
    let end = node.end_byte() as u32;
    let (start_line, start_col, utf16_start) = line_index.position(source, start);
    let (end_line, end_col, utf16_end) = line_index.position(source, end);
    crate::types::SourceSpan {
        byte_start: start,
        byte_end: end,
        utf16_start,
        utf16_end,
        start_line,
        start_col,
        end_line,
        end_col,
    }
}

fn collapse_snippet(raw: &str) -> String {
    let collapsed: String = raw
        .trim()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.chars().count() > 160 {
        let t: String = collapsed.chars().take(157).collect();
        format!("{t}...")
    } else {
        collapsed
    }
}

fn strip_quotes(s: &str) -> Option<String> {
    let trimmed = s.trim();
    for q in ["\"\"\"", "'''", "\"", "'"] {
        if trimmed.starts_with(q) && trimmed.ends_with(q) && trimmed.len() >= q.len() * 2 {
            return Some(trimmed[q.len()..trimmed.len() - q.len()].to_string());
        }
    }
    None
}

pub fn extract_python_file(input: &FileInput, language_label: &str) -> FileExtraction {
    let content_hash = sha256_hex(input.content.as_bytes());
    let line_index = LineIndex::new(&input.content);
    let line_count = line_index.line_count();
    let byte_length = input.content.len() as u32;

    let mut parser = Parser::new();
    let lang = tree_sitter_python::LANGUAGE.into();
    if let Err(err) = parser.set_language(&lang) {
        return FileExtraction {
            path: input.path.clone(),
            content_hash,
            language: language_label.to_string(),
            line_count,
            byte_length,
            partial_parse: true,
            imports: Vec::new(),
            exports: Vec::new(),
            diagnostics: vec![ParseDiagnostic {
                message: format!("Failed to initialize Python Tree-sitter parser: {err}"),
                severity: "error".to_string(),
                span: None,
            }],
            frameworks: Vec::new(),
        };
    }

    let Some(tree) = parser.parse(&input.content, None) else {
        return FileExtraction {
            path: input.path.clone(),
            content_hash,
            language: language_label.to_string(),
            line_count,
            byte_length,
            partial_parse: true,
            imports: Vec::new(),
            exports: Vec::new(),
            diagnostics: vec![ParseDiagnostic {
                message: "Python Tree-sitter parser returned no syntax tree.".to_string(),
                severity: "error".to_string(),
                span: None,
            }],
            frameworks: Vec::new(),
        };
    };

    let mut imports: Vec<ExtractedImport> = Vec::new();
    let mut exports: Vec<ExportedSymbol> = Vec::new();
    let mut diagnostics: Vec<ParseDiagnostic> = Vec::new();
    let mut seen_error_spans: BTreeSet<(usize, usize)> = BTreeSet::new();

    // Bounded iterative DFS traversal
    let root = tree.root_node();
    let mut stack: Vec<(Node<'_>, usize)> = vec![(root, 0)];
    let mut visited_count = 0usize;
    let mut truncated = false;

    while let Some((node, depth)) = stack.pop() {
        visited_count += 1;
        if visited_count > MAX_AST_NODES_VISITED {
            truncated = true;
            break;
        }

        if node.is_error() || node.is_missing() {
            let key = (node.start_byte(), node.end_byte());
            if seen_error_spans.insert(key) {
                diagnostics.push(ParseDiagnostic {
                    message: if node.is_missing() {
                        format!("Missing Python syntax token ({})", node.kind())
                    } else {
                        "Python syntax error".to_string()
                    },
                    severity: "error".to_string(),
                    span: Some(span_from_ts_node(&line_index, &input.content, node)),
                });
            }
        }

        match node.kind() {
            "import_statement" => {
                // `import a.b, c.d as e`
                let span = span_from_ts_node(&line_index, &input.content, node);
                let snippet = collapse_snippet(node_text(node, &input.content));
                let mut cursor = node.walk();
                for child in node.children(&mut cursor) {
                    let mod_text = match child.kind() {
                        "dotted_name" => Some(node_text(child, &input.content).trim().to_string()),
                        "aliased_import" => child
                            .child_by_field_name("name")
                            .map(|n| node_text(n, &input.content).trim().to_string()),
                        _ => None,
                    };
                    if let Some(spec) = mod_text.filter(|s| !s.is_empty()) {
                        let idx = imports.len() as u32;
                        imports.push(ExtractedImport {
                            index: idx,
                            specifier: Some(spec),
                            kind: RelationKind::Import,
                            is_type_only: false,
                            symbols: Vec::new(),
                            span,
                            raw_snippet: snippet.clone(),
                        });
                    }
                }
            }
            "import_from_statement" => {
                // `from .pkg import A, B` or `from pkg.sub import *`
                let span = span_from_ts_node(&line_index, &input.content, node);
                let snippet = collapse_snippet(node_text(node, &input.content));
                let mod_spec = node
                    .child_by_field_name("module_name")
                    .map(|n| node_text(n, &input.content).trim().to_string())
                    .or_else(|| {
                        let mut c = node.walk();
                        let found = node
                            .children(&mut c)
                            .find(|ch| ch.kind() == "relative_import" || ch.kind() == "dotted_name")
                            .map(|ch| node_text(ch, &input.content).trim().to_string());
                        found
                    });

                let mut symbols = Vec::new();
                let mut c = node.walk();
                for ch in node.children(&mut c) {
                    if ch.kind() == "dotted_name"
                        && node.child_by_field_name("module_name").map(|m| m.id()) != Some(ch.id())
                    {
                        symbols.push(node_text(ch, &input.content).trim().to_string());
                    } else if ch.kind() == "aliased_import" {
                        if let Some(n) = ch.child_by_field_name("name") {
                            symbols.push(node_text(n, &input.content).trim().to_string());
                        }
                    } else if ch.kind() == "wildcard_import" {
                        symbols.push("*".to_string());
                    }
                }

                if let Some(spec) = mod_spec.filter(|s| !s.is_empty()) {
                    let idx = imports.len() as u32;
                    imports.push(ExtractedImport {
                        index: idx,
                        specifier: Some(spec),
                        kind: RelationKind::Import,
                        is_type_only: false,
                        symbols,
                        span,
                        raw_snippet: snippet,
                    });
                }
            }
            "call" => {
                if let Some(func_node) = node.child_by_field_name("function") {
                    let fn_text = node_text(func_node, &input.content).trim();
                    if fn_text == "importlib.import_module" || fn_text == "__import__" {
                        let span = span_from_ts_node(&line_index, &input.content, node);
                        let snippet = collapse_snippet(node_text(node, &input.content));
                        let first_arg = node
                            .child_by_field_name("arguments")
                            .and_then(|args| args.named_child(0));
                        let static_spec = first_arg
                            .filter(|a| a.kind() == "string")
                            .and_then(|a| strip_quotes(node_text(a, &input.content)));

                        let idx = imports.len() as u32;
                        if let Some(spec) = static_spec {
                            imports.push(ExtractedImport {
                                index: idx,
                                specifier: Some(spec),
                                kind: RelationKind::DynamicImport,
                                is_type_only: false,
                                symbols: Vec::new(),
                                span,
                                raw_snippet: snippet,
                            });
                        } else {
                            imports.push(ExtractedImport {
                                index: idx,
                                specifier: None,
                                kind: RelationKind::DynamicUnresolvable,
                                is_type_only: false,
                                symbols: Vec::new(),
                                span,
                                raw_snippet: snippet,
                            });
                        }
                    }
                }
            }
            "function_definition" if depth <= 2 => {
                if let Some(name_node) = node.child_by_field_name("name") {
                    let name = node_text(name_node, &input.content).trim().to_string();
                    if !name.is_empty() && !name.starts_with('_') {
                        exports.push(ExportedSymbol {
                            name,
                            kind: "function".to_string(),
                            is_type_only: false,
                            span: span_from_ts_node(&line_index, &input.content, node),
                        });
                    }
                }
            }
            "class_definition" if depth <= 2 => {
                if let Some(name_node) = node.child_by_field_name("name") {
                    let name = node_text(name_node, &input.content).trim().to_string();
                    if !name.is_empty() && !name.starts_with('_') {
                        exports.push(ExportedSymbol {
                            name,
                            kind: "class".to_string(),
                            is_type_only: false,
                            span: span_from_ts_node(&line_index, &input.content, node),
                        });
                    }
                }
            }
            _ => {}
        }

        // Push children in reverse so left-to-right source order is preserved
        let child_count = node.child_count();
        for i in (0..child_count).rev() {
            if let Some(ch) = node.child(i) {
                stack.push((ch, depth + 1));
            }
        }
    }

    if truncated {
        diagnostics.push(ParseDiagnostic {
            message: format!(
                "Bounded Python AST traversal stopped at {MAX_AST_NODES_VISITED} nodes."
            ),
            severity: "warning".to_string(),
            span: None,
        });
    }

    let partial_parse = truncated || root.has_error() || !diagnostics.is_empty();

    FileExtraction {
        path: input.path.clone(),
        content_hash,
        language: language_label.to_string(),
        line_count,
        byte_length,
        partial_parse,
        imports,
        exports,
        diagnostics,
        frameworks: Vec::new(),
    }
}
