use crate::types::{FrameworkSignal, ModuleNode};
use std::collections::BTreeSet;

fn nextjs_route_from_app_path(path: &str) -> String {
    let stripped = path
        .strip_prefix("src/app/")
        .or_else(|| path.strip_prefix("app/"))
        .unwrap_or(path);
    let parts: Vec<&str> = stripped.split('/').collect();
    if parts.len() <= 1 {
        return "/".to_string();
    }
    let route_segs: Vec<&str> = parts[..parts.len() - 1]
        .iter()
        .copied()
        .filter(|seg| !(seg.starts_with('(') && seg.ends_with(')')))
        .collect();
    if route_segs.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", route_segs.join("/"))
    }
}

fn nextjs_route_from_pages_path(path: &str) -> String {
    let stripped = path
        .strip_prefix("src/pages/")
        .or_else(|| path.strip_prefix("pages/"))
        .unwrap_or(path);
    let no_ext = stripped
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(stripped);
    let clean = no_ext.strip_suffix("/index").unwrap_or(no_ext);
    if clean == "index" || clean.is_empty() {
        "/".to_string()
    } else {
        format!("/{clean}")
    }
}

pub fn detect_module_frameworks(
    path: &str,
    language: &str,
    content: Option<&str>,
    imported_externals: &BTreeSet<String>,
) -> Vec<FrameworkSignal> {
    let mut signals = Vec::new();
    let lower = path.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    let stem = base.split('.').next().unwrap_or(base);

    // 1. Next.js App Router & Pages Router file-system conventions
    if (lower.starts_with("app/") || lower.starts_with("src/app/"))
        && matches!(language, "ts" | "tsx" | "js" | "jsx" | "mts" | "mjs")
    {
        if stem == "page" {
            signals.push(FrameworkSignal {
                framework: "nextjs".to_string(),
                kind: "app_router_page".to_string(),
                route_path: Some(nextjs_route_from_app_path(path)),
                semantic_level: "convention_recognized".to_string(),
                note: "Recognized Next.js App Router page convention; dynamic runtime data fetching is not executed.".to_string(),
            });
        } else if stem == "route" {
            signals.push(FrameworkSignal {
                framework: "nextjs".to_string(),
                kind: "app_router_route".to_string(),
                route_path: Some(nextjs_route_from_app_path(path)),
                semantic_level: "convention_recognized".to_string(),
                note: "Recognized Next.js App Router HTTP route handler convention.".to_string(),
            });
        } else if stem == "layout" {
            signals.push(FrameworkSignal {
                framework: "nextjs".to_string(),
                kind: "app_router_layout".to_string(),
                route_path: Some(nextjs_route_from_app_path(path)),
                semantic_level: "convention_recognized".to_string(),
                note: "Recognized Next.js App Router layout convention.".to_string(),
            });
        }
    } else if (lower.starts_with("pages/") || lower.starts_with("src/pages/"))
        && !base.starts_with('_')
        && matches!(language, "ts" | "tsx" | "js" | "jsx")
    {
        let is_api = lower.starts_with("pages/api/") || lower.starts_with("src/pages/api/");
        signals.push(FrameworkSignal {
            framework: "nextjs".to_string(),
            kind: if is_api {
                "pages_router_api".to_string()
            } else {
                "pages_router_page".to_string()
            },
            route_path: Some(nextjs_route_from_pages_path(path)),
            semantic_level: "convention_recognized".to_string(),
            note: "Recognized Next.js Pages Router file convention.".to_string(),
        });
    }

    // 2. React / JSX / TSX & directive recognition
    if let Some(src) = content {
        let head_lines: String = src.lines().take(6).collect::<Vec<_>>().join("\n");
        if head_lines.contains("'use client'") || head_lines.contains("\"use client\"") {
            signals.push(FrameworkSignal {
                framework: "nextjs".to_string(),
                kind: "use_client_directive".to_string(),
                route_path: None,
                semantic_level: "convention_recognized".to_string(),
                note: "Module declares 'use client' boundary.".to_string(),
            });
        } else if head_lines.contains("'use server'") || head_lines.contains("\"use server\"") {
            signals.push(FrameworkSignal {
                framework: "nextjs".to_string(),
                kind: "use_server_directive".to_string(),
                route_path: None,
                semantic_level: "convention_recognized".to_string(),
                note: "Module declares 'use server' Server Action boundary.".to_string(),
            });
        }

        if language == "tsx" || language == "jsx" || imported_externals.contains("react") {
            signals.push(FrameworkSignal {
                framework: "react".to_string(),
                kind: "react_module".to_string(),
                route_path: None,
                semantic_level: "static_import_and_ast".to_string(),
                note: "React JSX/TSX module or React import detected.".to_string(),
            });
        }

        // 3. Express route recognition
        if imported_externals.contains("express")
            || src.contains("express.Router(")
            || src.contains("Router()")
        {
            let mut found_route = false;
            for method in ["get", "post", "put", "patch", "delete", "use"] {
                for receiver in ["app.", "router."] {
                    let needle = format!("{receiver}{method}(");
                    if let Some(idx) = src.find(&needle) {
                        let after = src[idx + needle.len()..].trim_start();
                        let route_lit = if let Some(rest) = after.strip_prefix('\'') {
                            rest.split('\'').next().map(|s| s.to_string())
                        } else if let Some(rest) = after.strip_prefix('"') {
                            rest.split('"').next().map(|s| s.to_string())
                        } else {
                            None
                        };
                        found_route = true;
                        signals.push(FrameworkSignal {
                            framework: "express".to_string(),
                            kind: format!("express_{method}_route"),
                            route_path: route_lit,
                            semantic_level: "convention_recognized".to_string(),
                            note: "Recognized Express route/middleware registration call.".to_string(),
                        });
                    }
                }
            }
            if !found_route && imported_externals.contains("express") {
                signals.push(FrameworkSignal {
                    framework: "express".to_string(),
                    kind: "express_module".to_string(),
                    route_path: None,
                    semantic_level: "static_import".to_string(),
                    note: "Imports express.".to_string(),
                });
            }
        }
    }

    // 4. Python framework recognition
    if language == "python" || language == "notebook_python" {
        for (pkg, fw) in [
            ("fastapi", "fastapi"),
            ("flask", "flask"),
            ("django", "django"),
        ] {
            if imported_externals.contains(pkg) {
                signals.push(FrameworkSignal {
                    framework: fw.to_string(),
                    kind: "python_web_framework".to_string(),
                    route_path: None,
                    semantic_level: "static_import".to_string(),
                    note: format!("Imports Python '{pkg}' package; framework-specific DI/routing semantics are not emulated."),
                });
            }
        }
    }

    signals
}

pub fn summarize_frameworks(modules: &[ModuleNode]) -> Vec<String> {
    let mut set = BTreeSet::new();
    for m in modules {
        for sig in &m.frameworks {
            set.insert(sig.framework.clone());
        }
    }
    set.into_iter().collect()
}
