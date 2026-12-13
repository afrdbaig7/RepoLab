use crate::types::{ModuleOwnership, OwnershipSummary};
use std::collections::{BTreeMap, BTreeSet};

struct CodeownersRule {
    pattern: String,
    owners: Vec<String>,
    line: u32,
}

fn split_codeowners_tokens(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' && i + 1 < chars.len() && chars[i + 1] == ' ' {
            cur.push(' ');
            i += 2;
            continue;
        }
        if ch == '#' && cur.is_empty() {
            break;
        }
        if ch.is_whitespace() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            i += 1;
            continue;
        }
        cur.push(ch);
        i += 1;
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

/// Case-sensitive segment glob matcher supporting `*`, `?`, and `**`.
fn match_segments(pat_segs: &[&str], path_segs: &[&str]) -> bool {
    if pat_segs.is_empty() {
        return path_segs.is_empty();
    }
    if pat_segs[0] == "**" {
        if pat_segs.len() == 1 {
            return true;
        }
        for skip in 0..=path_segs.len() {
            if match_segments(&pat_segs[1..], &path_segs[skip..]) {
                return true;
            }
        }
        return false;
    }
    if path_segs.is_empty() {
        return false;
    }
    if !match_single_segment(pat_segs[0], path_segs[0]) {
        return false;
    }
    match_segments(&pat_segs[1..], &path_segs[1..])
}

/// Case-sensitive single-segment glob matching `*` and `?` (does not cross `/`).
fn match_single_segment(pat: &str, text: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (m, n) = (p.len(), t.len());
    let mut dp = vec![vec![false; n + 1]; m + 1];
    dp[0][0] = true;
    for i in 1..=m {
        if p[i - 1] == '*' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=m {
        for j in 1..=n {
            if p[i - 1] == '*' {
                dp[i][j] = dp[i - 1][j] || dp[i][j - 1];
            } else if p[i - 1] == '?' || p[i - 1] == t[j - 1] {
                dp[i][j] = dp[i - 1][j - 1];
            }
        }
    }
    dp[m][n]
}

/// GitHub CODEOWNERS pattern matching (case-sensitive).
pub fn codeowners_pattern_matches(pattern: &str, repo_path: &str) -> bool {
    let clean_path = repo_path.trim_start_matches('/');
    let path_segs: Vec<&str> = clean_path.split('/').filter(|s| !s.is_empty()).collect();
    if path_segs.is_empty() {
        return false;
    }

    let trailing_slash = pattern.ends_with('/');
    let leading_slash = pattern.starts_with('/');
    let trimmed = pattern.trim_matches('/');
    if trimmed.is_empty() {
        // `/` matches everything in the repository
        return pattern == "/";
    }

    let has_internal_slash = trimmed.contains('/');
    let raw_pat_segs: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();

    let mut effective_segs: Vec<&str> = Vec::new();
    if !leading_slash && !has_internal_slash {
        // Unanchored basename or directory name matches at any depth
        effective_segs.push("**");
    }
    effective_segs.extend(raw_pat_segs);
    if trailing_slash {
        effective_segs.push("**");
    }

    if match_segments(&effective_segs, &path_segs) {
        return true;
    }

    // If pattern has no trailing slash and matches a directory prefix (e.g. `/src/ui` -> `/src/ui/**`)
    if !trailing_slash && !trimmed.ends_with('*') {
        let mut dir_segs = effective_segs;
        dir_segs.push("**");
        if match_segments(&dir_segs, &path_segs) {
            return true;
        }
    }

    false
}

pub fn evaluate_codeowners(
    source_file: Option<&str>,
    content: Option<&str>,
    policy_revision: &str,
    module_ids: &[String],
) -> OwnershipSummary {
    let mut coverage_notes = vec![
        "Declared owners from CODEOWNERS are static path declarations and do not represent live GitHub reviewer assignment or repository permissions.".to_string(),
    ];

    let (Some(src_file), Some(raw_text)) = (source_file, content) else {
        coverage_notes.push("No CODEOWNERS file found in .github/CODEOWNERS, CODEOWNERS, or docs/CODEOWNERS at the policy revision.".to_string());
        let mut modules = BTreeMap::new();
        for id in module_ids {
            modules.insert(
                id.clone(),
                ModuleOwnership {
                    module_id: id.clone(),
                    declared_owners: Vec::new(),
                    matched_pattern: None,
                    source_file: None,
                    source_line: None,
                    status: "unmatched".to_string(),
                },
            );
        }
        return OwnershipSummary {
            source_file: None,
            policy_revision: policy_revision.to_string(),
            unique_owners: Vec::new(),
            coverage_notes,
            modules,
        };
    };

    let mut rules: Vec<CodeownersRule> = Vec::new();
    let mut section_default_owners: Vec<String> = Vec::new();
    let mut in_section = false;

    for (idx, raw_line) in raw_text.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        // Section header syntax: [Section Name] or ^[Section][2] @owner
        if trimmed.starts_with('[') || trimmed.starts_with("^[") {
            in_section = true;
            if let Some(close_idx) = trimmed.rfind(']') {
                let after = trimmed[close_idx + 1..].trim();
                section_default_owners = split_codeowners_tokens(after)
                    .into_iter()
                    .filter(|t| t.starts_with('@') || t.contains('@'))
                    .collect();
            } else {
                section_default_owners.clear();
                coverage_notes.push(format!(
                    "{src_file}:{line_no}: Malformed CODEOWNERS section header '{trimmed}'."
                ));
            }
            continue;
        }

        let tokens = split_codeowners_tokens(trimmed);
        if tokens.is_empty() {
            continue;
        }
        let pattern = tokens[0].clone();

        if pattern.starts_with('!') {
            coverage_notes.push(format!(
                "{src_file}:{line_no}: Unsupported negation pattern '{pattern}' skipped (GitHub CODEOWNERS does not support '!')."
            ));
            continue;
        }
        if pattern.contains('[') || pattern.contains(']') {
            coverage_notes.push(format!(
                "{src_file}:{line_no}: Unsupported character-range pattern '{pattern}' skipped."
            ));
            continue;
        }

        let mut owners: Vec<String> = tokens[1..].to_vec();
        if owners.is_empty() && in_section && !section_default_owners.is_empty() {
            owners = section_default_owners.clone();
        }

        rules.push(CodeownersRule {
            pattern,
            owners,
            line: line_no,
        });
    }

    let mut modules = BTreeMap::new();
    let mut unique_owners_set = BTreeSet::new();

    for mod_id in module_ids {
        let mut last_match: Option<&CodeownersRule> = None;
        for rule in &rules {
            if codeowners_pattern_matches(&rule.pattern, mod_id) {
                last_match = Some(rule);
            }
        }

        match last_match {
            Some(rule) if !rule.owners.is_empty() => {
                for o in &rule.owners {
                    unique_owners_set.insert(o.clone());
                }
                modules.insert(
                    mod_id.clone(),
                    ModuleOwnership {
                        module_id: mod_id.clone(),
                        declared_owners: rule.owners.clone(),
                        matched_pattern: Some(rule.pattern.clone()),
                        source_file: Some(src_file.to_string()),
                        source_line: Some(rule.line),
                        status: "owned".to_string(),
                    },
                );
            }
            Some(rule) => {
                // Rule with 0 owners explicitly clears ownership in GitHub CODEOWNERS
                modules.insert(
                    mod_id.clone(),
                    ModuleOwnership {
                        module_id: mod_id.clone(),
                        declared_owners: Vec::new(),
                        matched_pattern: Some(rule.pattern.clone()),
                        source_file: Some(src_file.to_string()),
                        source_line: Some(rule.line),
                        status: "unmatched".to_string(),
                    },
                );
            }
            None => {
                modules.insert(
                    mod_id.clone(),
                    ModuleOwnership {
                        module_id: mod_id.clone(),
                        declared_owners: Vec::new(),
                        matched_pattern: None,
                        source_file: None,
                        source_line: None,
                        status: "unmatched".to_string(),
                    },
                );
            }
        }
    }

    OwnershipSummary {
        source_file: Some(src_file.to_string()),
        policy_revision: policy_revision.to_string(),
        unique_owners: unique_owners_set.into_iter().collect(),
        coverage_notes,
        modules,
    }
}
