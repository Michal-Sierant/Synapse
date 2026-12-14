use chrono::{DateTime, Duration, Utc};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

use crate::models::{Actor, Frontmatter, NodeStatus, NodeType, Priority};

#[derive(Debug, Clone, PartialEq)]
pub struct ExtractedWikilink {
    pub raw_target: String,
    pub lookup_key: String,
    pub alias: Option<String>,
    pub context_snippet: String,
}

#[derive(Debug, Clone)]
pub struct ParsedMarkdown {
    pub frontmatter: Frontmatter,
    pub body: String,
    pub raw_markdown: String,
    pub content_hash: String,
    pub links: Vec<ExtractedWikilink>,
}

pub fn normalize_rel_path(path: &str) -> String {
    path.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

pub fn slugify(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "untitled".to_string()
    } else {
        out
    }
}

pub fn humanize_stem(stem: &str) -> String {
    stem.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn infer_node_type_from_path(rel_path: &str) -> NodeType {
    let norm = normalize_rel_path(rel_path).to_lowercase();
    if let Some(first_dir) = norm.split('/').next() {
        match first_dir {
            "instructions" | "instruction" => return NodeType::Instruction,
            "projects" | "project" => return NodeType::Project,
            "skills" | "skill" => return NodeType::Skill,
            "conversations" | "conversation" => return NodeType::Conversation,
            "wiki" => return NodeType::Wiki,
            _ => {}
        }
    }
    let stem = file_stem_from_rel(&norm).to_lowercase();
    if stem == "brain" || stem == "philosophy" {
        NodeType::Core
    } else {
        NodeType::Wiki
    }
}

pub fn file_stem_from_rel(rel_path: &str) -> String {
    let norm = normalize_rel_path(rel_path);
    let file_name = norm.rsplit('/').next().unwrap_or(&norm);
    file_name
        .strip_suffix(".md")
        .or_else(|| file_name.strip_suffix(".MD"))
        .unwrap_or(file_name)
        .to_string()
}

pub fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let bytes = hasher.finalize();
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

pub fn is_modified_recently_by_agent(ts: Option<&str>) -> bool {
    let Some(raw) = ts else {
        return false;
    };
    let Ok(parsed) = DateTime::parse_from_rfc3339(raw.trim()) else {
        return false;
    };
    let dt_utc = parsed.with_timezone(&Utc);
    let diff = Utc::now().signed_duration_since(dt_utc);
    diff <= Duration::hours(24) && diff >= Duration::minutes(-5)
}

/// Splits leading YAML frontmatter (`---` on line 0 through next `---` line) from body.
pub fn split_frontmatter(raw: &str) -> (Option<String>, String) {
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let normalized = clean.replace("\r\n", "\n");
    let mut lines = normalized.split('\n');
    let Some(first) = lines.next() else {
        return (None, String::new());
    };
    if first.trim() != "---" {
        return (None, normalized);
    }

    let mut yaml_lines = Vec::new();
    let mut found_end = false;
    let mut body_lines = Vec::new();
    for line in lines {
        if !found_end && line.trim() == "---" {
            found_end = true;
            continue;
        }
        if !found_end {
            yaml_lines.push(line);
        } else {
            body_lines.push(line);
        }
    }

    if !found_end {
        return (None, normalized);
    }

    let yaml = yaml_lines.join("\n");
    let body = body_lines.join("\n").trim_start_matches('\n').to_string();
    (Some(yaml), body)
}

pub fn strip_leading_frontmatter(content: &str) -> String {
    let (_, body) = split_frontmatter(content);
    body
}

fn extract_first_h1(body: &str) -> Option<String> {
    let mut in_fence: Option<(char, usize)> = None;
    for line in body.lines() {
        let trimmed = line.trim_start();
        if let Some((fc, flen)) = in_fence {
            if is_closing_fence(trimmed, fc, flen) {
                in_fence = None;
            }
            continue;
        }
        if let Some((fc, flen)) = detect_opening_fence(trimmed) {
            in_fence = Some((fc, flen));
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let title = rest.trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}

fn yaml_has_explicit_type_key(yaml_str: &str) -> bool {
    if let Ok(serde_yaml::Value::Mapping(map)) = serde_yaml::from_str::<serde_yaml::Value>(yaml_str)
    {
        return map.keys().any(|k| k.as_str() == Some("type"));
    }
    false
}

fn parse_yaml_resilient(yaml_str: &str, inferred_type: NodeType) -> Frontmatter {
    if let Ok(mut fm) = serde_yaml::from_str::<Frontmatter>(yaml_str) {
        if !yaml_has_explicit_type_key(yaml_str) {
            fm.node_type = inferred_type;
        }
        return fm;
    }

    // Fallback: parse into generic YAML mapping and extract valid fields one-by-one.
    let mut fm = Frontmatter {
        node_type: inferred_type,
        ..Frontmatter::default()
    };

    if let Ok(serde_yaml::Value::Mapping(map)) = serde_yaml::from_str::<serde_yaml::Value>(yaml_str)
    {
        for (k, v) in map {
            let Some(key) = k.as_str() else { continue };
            match key {
                "id" => {
                    if let Some(s) = v.as_str() {
                        fm.id = s.trim().to_string();
                    }
                }
                "type" | "node_type" => {
                    if let Some(s) = v.as_str() {
                        fm.node_type = NodeType::from_str_lossy(s);
                    }
                }
                "title" => {
                    if let Some(s) = v.as_str() {
                        fm.title = s.trim().to_string();
                    }
                }
                "description" => {
                    if let Some(s) = v.as_str() {
                        fm.description = s.trim().to_string();
                    }
                }
                "tags" => {
                    if let Some(seq) = v.as_sequence() {
                        fm.tags = seq
                            .iter()
                            .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
                            .filter(|s| !s.is_empty())
                            .collect();
                    } else if let Some(s) = v.as_str() {
                        fm.tags = s
                            .split(',')
                            .map(|t| t.trim().to_string())
                            .filter(|t| !t.is_empty())
                            .collect();
                    }
                }
                "status" => {
                    if let Some(s) = v.as_str() {
                        fm.status = NodeStatus::from_str_lossy(s);
                    }
                }
                "updated_at" => {
                    if let Some(s) = v.as_str() {
                        fm.updated_at = s.trim().to_string();
                    }
                }
                "agent_writable" => {
                    if let Some(b) = v.as_bool() {
                        fm.agent_writable = b;
                    }
                }
                "priority" => {
                    if let Some(s) = v.as_str() {
                        fm.priority = Priority::from_str_lossy(s);
                    }
                }
                "last_modified_by" => {
                    if let Some(s) = v.as_str() {
                        fm.last_modified_by = Some(Actor::from_str_lossy(s));
                    }
                }
                "last_agent_modified_at" => {
                    if let Some(s) = v.as_str() {
                        fm.last_agent_modified_at = Some(s.trim().to_string());
                    }
                }
                _ => {}
            }
        }
    }

    fm
}

pub fn parse_markdown(rel_path: &str, raw: &str) -> ParsedMarkdown {
    let norm_rel = normalize_rel_path(rel_path);
    let stem = file_stem_from_rel(&norm_rel);
    let inferred_type = infer_node_type_from_path(&norm_rel);

    let (yaml_opt, body) = split_frontmatter(raw);
    let mut fm = match yaml_opt {
        Some(ref y) => parse_yaml_resilient(y, inferred_type),
        None => Frontmatter {
            node_type: inferred_type,
            ..Frontmatter::default()
        },
    };

    if fm.id.trim().is_empty() {
        fm.id = slugify(&stem);
    }
    if fm.title.trim().is_empty() {
        fm.title = extract_first_h1(&body).unwrap_or_else(|| humanize_stem(&stem));
    }
    if fm.updated_at.trim().is_empty() {
        fm.updated_at = chrono::Utc::now().format("%Y-%m-%d").to_string();
    }

    let links = extract_wikilinks(&body);
    let raw_normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw).replace("\r\n", "\n");
    let content_hash = sha256_hex(&raw_normalized);

    ParsedMarkdown {
        frontmatter: fm,
        body,
        raw_markdown: raw_normalized,
        content_hash,
        links,
    }
}

pub fn serialize_markdown(frontmatter: &Frontmatter, body: &str) -> String {
    let clean_body = strip_leading_frontmatter(body);
    let yaml = serde_yaml::to_string(frontmatter).unwrap_or_default();
    let yaml_trimmed = yaml
        .strip_prefix("---\n")
        .unwrap_or(&yaml)
        .trim_end_matches('\n');
    let body_trimmed = clean_body.trim_start_matches('\n');
    if body_trimmed.is_empty() {
        format!("---\n{yaml_trimmed}\n---\n")
    } else {
        format!("---\n{yaml_trimmed}\n---\n\n{body_trimmed}\n")
    }
}

fn detect_opening_fence(trimmed_start: &str) -> Option<(char, usize)> {
    let first = trimmed_start.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed_start.chars().take_while(|&c| c == first).count();
    if count >= 3 {
        // CommonMark: backtick info string cannot contain backticks
        if first == '`' && trimmed_start[count..].contains('`') {
            return None;
        }
        Some((first, count))
    } else {
        None
    }
}

fn is_closing_fence(trimmed_start: &str, fence_char: char, min_len: usize) -> bool {
    let count = trimmed_start
        .chars()
        .take_while(|&c| c == fence_char)
        .count();
    if count < min_len {
        return false;
    }
    trimmed_start[count..].trim().is_empty()
}

/// Masks inline code spans (`...` or ``...``) on a single line by replacing their interior
/// with spaces so byte positions remain aligned with the original line.
fn strip_inline_code_for_scan(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = bytes.to_vec();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let start = i;
            let mut tick_len = 0;
            while i < bytes.len() && bytes[i] == b'`' {
                tick_len += 1;
                i += 1;
            }
            // Search for matching closing tick_len backticks on the same line
            let mut j = i;
            let mut matched_end = None;
            while j < bytes.len() {
                if bytes[j] == b'`' {
                    let close_start = j;
                    let mut close_len = 0;
                    while j < bytes.len() && bytes[j] == b'`' {
                        close_len += 1;
                        j += 1;
                    }
                    if close_len == tick_len {
                        matched_end = Some(close_start + close_len);
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            if let Some(end_idx) = matched_end {
                for b in &mut out[start..end_idx] {
                    *b = b' ';
                }
                i = end_idx;
            }
        } else {
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn wikilink_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[\[([^\]|\r\n]+?)(?:\|([^\]\r\n]+?))?\]\]").unwrap())
}

pub fn extract_wikilinks(body: &str) -> Vec<ExtractedWikilink> {
    let re = wikilink_regex();
    let mut results = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;

    for raw_line in body.lines() {
        let trimmed_start = raw_line.trim_start();
        if let Some((fc, flen)) = in_fence {
            if is_closing_fence(trimmed_start, fc, flen) {
                in_fence = None;
            }
            continue;
        }
        if let Some((fc, flen)) = detect_opening_fence(trimmed_start) {
            in_fence = Some((fc, flen));
            continue;
        }

        let scan_line = strip_inline_code_for_scan(raw_line);
        let snippet = raw_line.trim().chars().take(180).collect::<String>();

        for cap in re.captures_iter(&scan_line) {
            let raw_target = cap[1].trim().to_string();
            if raw_target.is_empty() {
                continue;
            }
            let lookup_key = raw_target
                .split('#')
                .next()
                .unwrap_or(&raw_target)
                .trim()
                .to_string();
            if lookup_key.is_empty() {
                continue;
            }
            let alias = cap
                .get(2)
                .map(|m| m.as_str().trim().to_string())
                .filter(|s| !s.is_empty());

            results.push(ExtractedWikilink {
                raw_target,
                lookup_key,
                alias,
                context_snippet: snippet.clone(),
            });
        }
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_yaml_frontmatter_and_extracts_wikilinks_ignoring_code() {
        let md = r#"---
id: test-note
type: project
title: Test Note
description: A test project note
tags:
  - rust
  - mcp
status: active
updated_at: 2026-12-13
agent_writable: false
priority: high
---

# Test Note

Real link [[brain|Main Brain]] and heading link [[philosophy#autonomy|Autonomy]] and [[synapse-knowledge-engine]].

Inline code `[[ignored-inline]]` and ``[[also-ignored]]`` must not match.

```markdown
[[ignored-in-backtick-fence]]
```

~~~text
[[ignored-in-tilde-fence|Nope]]
~~~

Trailing link [[coding-standards]].
"#;
        let parsed = parse_markdown("projects/test-note.md", md);
        assert_eq!(parsed.frontmatter.id, "test-note");
        assert_eq!(parsed.frontmatter.node_type, NodeType::Project);
        assert_eq!(parsed.frontmatter.title, "Test Note");
        assert!(!parsed.frontmatter.agent_writable);
        assert_eq!(parsed.frontmatter.priority, Priority::High);
        assert_eq!(parsed.frontmatter.tags, vec!["rust", "mcp"]);

        let targets: Vec<&str> = parsed
            .links
            .iter()
            .map(|l| l.lookup_key.as_str())
            .collect();
        assert_eq!(
            targets,
            vec![
                "brain",
                "philosophy",
                "synapse-knowledge-engine",
                "coding-standards"
            ]
        );
        assert_eq!(parsed.links[0].alias.as_deref(), Some("Main Brain"));
        assert_eq!(parsed.links[1].raw_target, "philosophy#autonomy");
        assert_eq!(parsed.links[1].alias.as_deref(), Some("Autonomy"));
    }

    #[test]
    fn malformed_frontmatter_falls_back_gracefully() {
        let md = r#"---
id: custom-id
type: [not_valid
title: Hand Edited Title
---

# Fallback Heading

Body with [[brain]].
"#;
        let parsed = parse_markdown("skills/hand-edited.md", md);
        assert_eq!(parsed.frontmatter.node_type, NodeType::Skill);
        assert_eq!(parsed.frontmatter.id, "hand-edited");
        assert_eq!(parsed.frontmatter.title, "Fallback Heading");
        assert_eq!(parsed.links.len(), 1);
        assert_eq!(parsed.links[0].lookup_key, "brain");
    }

    #[test]
    fn double_frontmatter_is_stripped() {
        let content = "---\nid: bad\n---\n\n# Clean Body\nHello";
        assert_eq!(strip_leading_frontmatter(content), "# Clean Body\nHello");
    }

    #[test]
    fn description_containing_type_colon_does_not_override_folder_inference() {
        let md = "---\nid: arch-note\ntitle: Arch Note\ndescription: \"Note type: architecture\"\n---\n\n# Arch Note\n";
        let parsed = parse_markdown("projects/arch-note.md", md);
        assert_eq!(parsed.frontmatter.node_type, NodeType::Project);
    }
}
