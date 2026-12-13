use crate::framework::detect_module_frameworks;
use crate::python::extract_python_file;
use crate::types::{
    ExportedSymbol, ExtractedImport, FileExtraction, FileInput, ParseDiagnostic, RelationKind,
    SourceSpan,
};
use oxc_allocator::Allocator;
use oxc_ast::ast::{
    BindingPattern, CallExpression, Declaration, ExportAllDeclaration, ExportDefaultDeclaration,
    ExportNamedDeclaration, Expression, ImportDeclaration, ImportDeclarationSpecifier,
    ImportExpression, ImportOrExportKind, ModuleExportName, TSImportEqualsDeclaration,
    TSModuleReference,
};
use oxc_ast_visit::walk;
use oxc_ast_visit::Visit;
use oxc_parser::Parser;
use oxc_span::{SourceType, Span};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

/// Precomputed byte-offset and UTF-16 code-unit offset line table for a source file.
pub struct LineIndex {
    line_starts_byte: Vec<usize>,
    line_starts_utf16: Vec<usize>,
}

impl LineIndex {
    pub fn new(source: &str) -> Self {
        let mut line_starts_byte = vec![0usize];
        let mut line_starts_utf16 = vec![0usize];
        let mut utf16_pos = 0usize;

        for (byte_idx, ch) in source.char_indices() {
            utf16_pos += ch.len_utf16();
            if ch == '\n' {
                line_starts_byte.push(byte_idx + 1);
                line_starts_utf16.push(utf16_pos);
            }
        }

        Self {
            line_starts_byte,
            line_starts_utf16,
        }
    }

    pub fn line_count(&self) -> u32 {
        self.line_starts_byte.len() as u32
    }

    fn clamp_char_boundary(source: &str, offset: usize) -> usize {
        let mut idx = offset.min(source.len());
        while idx > 0 && !source.is_char_boundary(idx) {
            idx -= 1;
        }
        idx
    }

    /// Converts a UTF-8 byte offset to (1-based line, 1-based UTF-16 col, 0-based UTF-16 offset).
    pub fn position(&self, source: &str, byte_offset: u32) -> (u32, u32, u32) {
        let safe_byte = Self::clamp_char_boundary(source, byte_offset as usize);
        let line_idx = match self.line_starts_byte.binary_search(&safe_byte) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        };
        let line_byte_start = self.line_starts_byte[line_idx];
        let slice = &source[line_byte_start..safe_byte];
        let col_utf16 = slice.encode_utf16().count();
        let utf16_offset = self.line_starts_utf16[line_idx] + col_utf16;
        (
            (line_idx + 1) as u32,
            (col_utf16 + 1) as u32,
            utf16_offset as u32,
        )
    }

    pub fn span_to_source_span(&self, source: &str, span: Span) -> SourceSpan {
        let byte_start = Self::clamp_char_boundary(source, span.start as usize) as u32;
        let byte_end = Self::clamp_char_boundary(source, span.end as usize) as u32;
        let (start_line, start_col, utf16_start) = self.position(source, byte_start);
        let (end_line, end_col, utf16_end) = self.position(source, byte_end);
        SourceSpan {
            byte_start,
            byte_end,
            utf16_start,
            utf16_end,
            start_line,
            start_col,
            end_line,
            end_col,
        }
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

pub fn detect_language(path: &str) -> Option<(&'static str, SourceType)> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".d.ts") || lower.ends_with(".d.mts") || lower.ends_with(".d.cts") {
        let st = SourceType::d_ts();
        return Some(("dts", st));
    }
    let st = SourceType::from_path(path).ok()?;
    let lang = if lower.ends_with(".tsx") {
        "tsx"
    } else if lower.ends_with(".ts") {
        "ts"
    } else if lower.ends_with(".mts") {
        "mts"
    } else if lower.ends_with(".cts") {
        "cts"
    } else if lower.ends_with(".jsx") {
        "jsx"
    } else if lower.ends_with(".mjs") {
        "mjs"
    } else if lower.ends_with(".cjs") {
        "cjs"
    } else if lower.ends_with(".js") {
        "js"
    } else {
        "js"
    };
    Some((lang, st))
}

fn module_export_name_str(name: &ModuleExportName<'_>) -> String {
    match name {
        ModuleExportName::IdentifierName(id) => id.name.to_string(),
        ModuleExportName::IdentifierReference(id) => id.name.to_string(),
        ModuleExportName::StringLiteral(s) => s.value.to_string(),
    }
}

fn extract_binding_names(pattern: &BindingPattern<'_>, out: &mut Vec<String>) {
    match pattern {
        BindingPattern::BindingIdentifier(id) => out.push(id.name.to_string()),
        BindingPattern::ObjectPattern(obj) => {
            for prop in &obj.properties {
                extract_binding_names(&prop.value, out);
            }
            if let Some(rest) = &obj.rest {
                extract_binding_names(&rest.argument, out);
            }
        }
        BindingPattern::ArrayPattern(arr) => {
            for elem in arr.elements.iter().flatten() {
                extract_binding_names(elem, out);
            }
            if let Some(rest) = &arr.rest {
                extract_binding_names(&rest.argument, out);
            }
        }
        BindingPattern::AssignmentPattern(assign) => {
            extract_binding_names(&assign.left, out);
        }
    }
}

fn raw_snippet(source: &str, span: Span) -> String {
    let start = LineIndex::clamp_char_boundary(source, span.start as usize);
    let end = LineIndex::clamp_char_boundary(source, span.end as usize);
    let raw = source[start..end].trim();
    let collapsed: String = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.chars().count() > 160 {
        let truncated: String = collapsed.chars().take(157).collect();
        format!("{truncated}...")
    } else {
        collapsed
    }
}

fn static_string_from_expr(expr: &Expression<'_>) -> Option<String> {
    match expr {
        Expression::StringLiteral(s) => Some(s.value.to_string()),
        Expression::TemplateLiteral(tpl) if tpl.expressions.is_empty() => {
            tpl.quasis.first().map(|q| q.value.raw.to_string())
        }
        Expression::ParenthesizedExpression(paren) => static_string_from_expr(&paren.expression),
        _ => None,
    }
}

struct Extractor<'a> {
    source: &'a str,
    line_index: &'a LineIndex,
    imports: Vec<ExtractedImport>,
    exports: Vec<ExportedSymbol>,
}

impl<'a> Extractor<'a> {
    fn push_import(
        &mut self,
        specifier: Option<String>,
        kind: RelationKind,
        is_type_only: bool,
        symbols: Vec<String>,
        span: Span,
    ) {
        let index = self.imports.len() as u32;
        self.imports.push(ExtractedImport {
            index,
            specifier,
            kind,
            is_type_only,
            symbols,
            span: self.line_index.span_to_source_span(self.source, span),
            raw_snippet: raw_snippet(self.source, span),
        });
    }

    fn push_export(&mut self, name: String, kind: &str, is_type_only: bool, span: Span) {
        self.exports.push(ExportedSymbol {
            name,
            kind: kind.to_string(),
            is_type_only,
            span: self.line_index.span_to_source_span(self.source, span),
        });
    }
}

impl<'a> Visit<'a> for Extractor<'a> {
    fn visit_import_declaration(&mut self, decl: &ImportDeclaration<'a>) {
        let specifier = decl.source.value.to_string();
        let mut symbols = Vec::new();
        let mut has_value_specifier = false;
        let mut has_any_specifier = false;

        if let Some(specs) = &decl.specifiers {
            for spec in specs {
                has_any_specifier = true;
                match spec {
                    ImportDeclarationSpecifier::ImportSpecifier(s) => {
                        if s.import_kind != ImportOrExportKind::Type {
                            has_value_specifier = true;
                        }
                        symbols.push(module_export_name_str(&s.imported));
                    }
                    ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => {
                        has_value_specifier = true;
                        symbols.push("default".to_string());
                    }
                    ImportDeclarationSpecifier::ImportNamespaceSpecifier(_) => {
                        has_value_specifier = true;
                        symbols.push("*".to_string());
                    }
                }
            }
        }

        let is_type_only = decl.import_kind == ImportOrExportKind::Type
            || (has_any_specifier && !has_value_specifier);

        let kind = if !has_any_specifier {
            if decl.import_kind == ImportOrExportKind::Type {
                RelationKind::ImportType
            } else {
                RelationKind::ImportSideEffect
            }
        } else if is_type_only {
            RelationKind::ImportType
        } else {
            RelationKind::Import
        };

        self.push_import(Some(specifier), kind, is_type_only, symbols, decl.span);
    }

    fn visit_export_named_declaration(&mut self, decl: &ExportNamedDeclaration<'a>) {
        let decl_is_type = decl.export_kind == ImportOrExportKind::Type;

        if let Some(source) = &decl.source {
            let mut symbols = Vec::new();
            let mut has_value = false;
            for spec in &decl.specifiers {
                if spec.export_kind != ImportOrExportKind::Type {
                    has_value = true;
                }
                symbols.push(module_export_name_str(&spec.exported));
            }
            let is_type_only = decl_is_type || (!decl.specifiers.is_empty() && !has_value);
            let kind = if is_type_only {
                RelationKind::ReexportType
            } else {
                RelationKind::Reexport
            };
            self.push_import(
                Some(source.value.to_string()),
                kind,
                is_type_only,
                symbols.clone(),
                decl.span,
            );
            for sym in symbols {
                self.push_export(sym, "reexport", is_type_only, decl.span);
            }
        } else {
            for spec in &decl.specifiers {
                let is_type = decl_is_type || spec.export_kind == ImportOrExportKind::Type;
                self.push_export(
                    module_export_name_str(&spec.exported),
                    if is_type { "type" } else { "value" },
                    is_type,
                    spec.span,
                );
            }
            if let Some(inner) = &decl.declaration {
                match inner {
                    Declaration::FunctionDeclaration(f) => {
                        if let Some(id) = &f.id {
                            self.push_export(id.name.to_string(), "function", false, f.span);
                        }
                    }
                    Declaration::ClassDeclaration(c) => {
                        if let Some(id) = &c.id {
                            self.push_export(id.name.to_string(), "class", false, c.span);
                        }
                    }
                    Declaration::VariableDeclaration(v) => {
                        let mut names = Vec::new();
                        for d in &v.declarations {
                            extract_binding_names(&d.id, &mut names);
                        }
                        for n in names {
                            self.push_export(n, "const", false, v.span);
                        }
                    }
                    Declaration::TSTypeAliasDeclaration(t) => {
                        self.push_export(t.id.name.to_string(), "type", true, t.span);
                    }
                    Declaration::TSInterfaceDeclaration(i) => {
                        self.push_export(i.id.name.to_string(), "interface", true, i.span);
                    }
                    Declaration::TSEnumDeclaration(e) => {
                        self.push_export(e.id.name.to_string(), "enum", false, e.span);
                    }
                    Declaration::TSModuleDeclaration(m) => {
                        let name = match &m.id {
                            oxc_ast::ast::TSModuleDeclarationName::Identifier(id) => {
                                id.name.to_string()
                            }
                            oxc_ast::ast::TSModuleDeclarationName::StringLiteral(s) => {
                                s.value.to_string()
                            }
                        };
                        self.push_export(name, "namespace", false, m.span);
                    }
                    Declaration::TSGlobalDeclaration(_) => {}
                    Declaration::TSImportEqualsDeclaration(imp_eq) => {
                        self.push_export(
                            imp_eq.id.name.to_string(),
                            "import_equals",
                            imp_eq.import_kind == ImportOrExportKind::Type,
                            imp_eq.span,
                        );
                    }
                }
            }
        }
        walk::walk_export_named_declaration(self, decl);
    }

    fn visit_export_default_declaration(&mut self, decl: &ExportDefaultDeclaration<'a>) {
        self.push_export("default".to_string(), "default", false, decl.span);
        walk::walk_export_default_declaration(self, decl);
    }

    fn visit_export_all_declaration(&mut self, decl: &ExportAllDeclaration<'a>) {
        let is_type_only = decl.export_kind == ImportOrExportKind::Type;
        let kind = if is_type_only {
            RelationKind::ReexportType
        } else {
            RelationKind::Reexport
        };
        let symbols = match &decl.exported {
            Some(exported) => vec![module_export_name_str(exported)],
            None => vec!["*".to_string()],
        };
        self.push_import(
            Some(decl.source.value.to_string()),
            kind,
            is_type_only,
            symbols.clone(),
            decl.span,
        );
        for sym in symbols {
            self.push_export(sym, "reexport", is_type_only, decl.span);
        }
    }

    fn visit_ts_import_equals_declaration(&mut self, decl: &TSImportEqualsDeclaration<'a>) {
        if let TSModuleReference::ExternalModuleReference(ext) = &decl.module_reference {
            let is_type_only = decl.import_kind == ImportOrExportKind::Type;
            self.push_import(
                Some(ext.expression.value.to_string()),
                RelationKind::ImportEquals,
                is_type_only,
                vec![decl.id.name.to_string()],
                decl.span,
            );
        }
    }

    fn visit_import_expression(&mut self, expr: &ImportExpression<'a>) {
        if let Some(specifier) = static_string_from_expr(&expr.source) {
            self.push_import(
                Some(specifier),
                RelationKind::DynamicImport,
                false,
                vec![],
                expr.span,
            );
        } else {
            self.push_import(
                None,
                RelationKind::DynamicUnresolvable,
                false,
                vec![],
                expr.span,
            );
        }
        walk::walk_import_expression(self, expr);
    }

    fn visit_call_expression(&mut self, expr: &CallExpression<'a>) {
        if let Expression::Identifier(callee) = &expr.callee {
            if callee.name == "require" && expr.arguments.len() == 1 {
                if let Some(arg_expr) = expr.arguments[0].as_expression() {
                    if let Some(specifier) = static_string_from_expr(arg_expr) {
                        self.push_import(
                            Some(specifier),
                            RelationKind::Require,
                            false,
                            vec![],
                            expr.span,
                        );
                    } else {
                        self.push_import(
                            None,
                            RelationKind::DynamicUnresolvable,
                            false,
                            vec![],
                            expr.span,
                        );
                    }
                }
            }
        }
        walk::walk_call_expression(self, expr);
    }
}

pub fn extract_file(input: &FileInput) -> FileExtraction {
    let lower_path = input.path.to_ascii_lowercase();
    if lower_path.ends_with(".py") || lower_path.ends_with(".pyi") {
        let mut fe = extract_python_file(input, "python");
        let ext_pkgs = collect_imported_packages(&fe.imports);
        fe.frameworks = detect_module_frameworks(&fe.path, &fe.language, Some(&input.content), &ext_pkgs);
        return fe;
    }
    if lower_path.ends_with(".ipynb") {
        let is_js_nb = input.content.starts_with("// repolab-notebook-lang: js");
        if !is_js_nb {
            let mut fe = extract_python_file(input, "notebook_python");
            let ext_pkgs = collect_imported_packages(&fe.imports);
            fe.frameworks = detect_module_frameworks(&fe.path, &fe.language, Some(&input.content), &ext_pkgs);
            return fe;
        }
    }

    let content_hash = sha256_hex(input.content.as_bytes());
    let line_index = LineIndex::new(&input.content);
    let line_count = line_index.line_count();
    let byte_length = input.content.len() as u32;

    let (language, source_type) = if lower_path.ends_with(".ipynb") {
        ("notebook_js", SourceType::mjs())
    } else if let Some(pair) = detect_language(&input.path) {
        pair
    } else {
        return FileExtraction {
            path: input.path.clone(),
            content_hash,
            language: "unsupported".to_string(),
            line_count,
            byte_length,
            partial_parse: true,
            imports: Vec::new(),
            exports: Vec::new(),
            diagnostics: vec![ParseDiagnostic {
                message: format!("Unsupported file extension for path '{}'", input.path),
                severity: "warning".to_string(),
                span: None,
            }],
            frameworks: Vec::new(),
        };
    };

    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, &input.content, source_type).parse();

    let mut extractor = Extractor {
        source: &input.content,
        line_index: &line_index,
        imports: Vec::new(),
        exports: Vec::new(),
    };
    extractor.visit_program(&parsed.program);

    let diagnostics: Vec<ParseDiagnostic> = parsed
        .errors
        .iter()
        .map(|err| {
            let span = err.labels.as_ref().and_then(|labels| {
                labels.first().map(|lbl| {
                    let start = lbl.offset() as u32;
                    let end = (lbl.offset() + lbl.len()) as u32;
                    line_index.span_to_source_span(&input.content, Span::new(start, end))
                })
            });
            ParseDiagnostic {
                message: err.to_string(),
                severity: "error".to_string(),
                span,
            }
        })
        .collect();

    let partial_parse = parsed.panicked || !diagnostics.is_empty();
    let ext_pkgs = collect_imported_packages(&extractor.imports);
    let frameworks = detect_module_frameworks(&input.path, language, Some(&input.content), &ext_pkgs);

    FileExtraction {
        path: input.path.clone(),
        content_hash,
        language: language.to_string(),
        line_count,
        byte_length,
        partial_parse,
        imports: extractor.imports,
        exports: extractor.exports,
        diagnostics,
        frameworks,
    }
}

fn collect_imported_packages(imports: &[ExtractedImport]) -> BTreeSet<String> {
    let mut pkgs = BTreeSet::new();
    for imp in imports {
        if let Some(spec) = &imp.specifier {
            if !spec.starts_with('.') && !spec.starts_with('/') {
                let top = if spec.starts_with('@') {
                    spec.split('/').take(2).collect::<Vec<_>>().join("/")
                } else {
                    spec.split(&['/', '.'][..]).next().unwrap_or(spec).to_string()
                };
                if !top.is_empty() {
                    pkgs.insert(top);
                }
            }
        }
    }
    pkgs
}

pub fn extract_files(inputs: &[FileInput]) -> Vec<FileExtraction> {
    let mut results: Vec<FileExtraction> = inputs.iter().map(extract_file).collect();
    results.sort_by(|a, b| a.path.cmp(&b.path));
    results
}
