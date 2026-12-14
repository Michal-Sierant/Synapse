use std::fs;
use std::path::Path;

use crate::models::Result;

struct SeedFile {
    rel_path: &'static str,
    content: &'static str,
}

const SEED_FILES: &[SeedFile] = &[
    SeedFile {
        rel_path: "brain.md",
        content: r#"---
id: brain
type: core
title: Brain — Core Knowledge Map
description: Primary entry point, active focus, project index, and navigation map for human and AI agents.
tags:
  - core
  - navigation
  - boot
status: active
updated_at: 2026-12-13
agent_writable: true
priority: high
---

# Brain — Core Knowledge Map

Welcome to **Synapse**, a local-first AI agent knowledge base engineered for long-term memory, operating instructions, and reusable procedures.

## Core Boot Sequence

Every AI session should begin by reading this map alongside [[philosophy|Agent Philosophy & Constitution]] and [[vault-operating-manual|Vault Operating Manual]].

## Active Projects

- [[synapse-knowledge-engine|Synapse Knowledge Engine]] — Native Rust + Tauri v2 desktop workspace and universal MCP server (`active`, `high` priority).
- [[autonomous-research-pipeline|Autonomous Research Pipeline]] — Structured literature synthesis and skill distillation workflow (`active`, `medium` priority).

## Operating Instructions & Standards

- [[coding-standards|Engineering & Coding Standards]] — Rust, TypeScript, and local-first architecture invariants.
- [[communication-style|Communication Style Guide]] — Concise, high-signal, English-only collaboration norms.

## Reusable Skills Registry

- [[vault-operating-manual|Vault Operating Manual]] — Slug conventions, `[[wikilink]]` hygiene, and Agent Inbox protocol.
- [[conversation-memory-protocol|Conversation Memory Protocol]] — How to log high-signal session summaries into `/conversations/`.
- [[skill-authoring-guide|Skill Authoring Guide]] — Template and trigger design for `save_new_skill`.

## Reference Architecture & Wiki

- [[model-context-protocol|Model Context Protocol (MCP)]] — Universal `stdio` and HTTP/SSE interoperability.
- [[local-first-architecture|Local-First Architecture]] — Portable Markdown storage paired with SQLite WAL + FTS5.

## Recent Session Memory

- [[2026-12-13-architecture-kickoff|2026-12-13 Architecture Kickoff]] — Initial design alignment and milestone breakdown.
"#,
    },
    SeedFile {
        rel_path: "philosophy.md",
        content: r#"---
id: philosophy
type: core
title: Philosophy — Agent Constitution
description: Non-negotiable operating principles, autonomy boundaries, and knowledge integrity rules for all AI agents.
tags:
  - core
  - constitution
  - governance
status: active
updated_at: 2026-12-13
agent_writable: false
priority: high
---

# Philosophy — Agent Constitution

This document defines the immutable operating constitution of this vault. Because `agent_writable` is set to `false`, no external MCP client or local AI model may overwrite this file directly; any proposed amendments must pass through **Agent Inbox** for explicit human review.

## Core Principles

1. **Local-First Sovereignty:** Plain Markdown files with YAML frontmatter remain the single durable source of truth. Index databases under `.synapse/` are strictly derived artifacts.
2. **High-Signal Memory Over Noise:** Record durable decisions, verified procedures, and structural links—never raw transcript dumps. Follow [[conversation-memory-protocol|Conversation Memory Protocol]] when summarizing sessions.
3. **Explicit Autonomy Boundaries:**
   - Local Ollama sessions default to **Read-Only** until the human explicitly enables Vault Editing.
   - Protected nodes (`agent_writable: false`) always route modifications through the Agent Inbox approval queue.
4. **Graph-Connected Knowledge:** Every new node should integrate into the graph with meaningful `[[wikilinks]]` rather than remaining an isolated orphan. See [[vault-operating-manual|Vault Operating Manual]].
5. **Clarity & Precision:** All notes, skills, and interface artifacts are authored in clear, idiomatic English in accordance with [[communication-style|Communication Style Guide]] and [[coding-standards|Coding Standards]].
"#,
    },
    SeedFile {
        rel_path: "skills/vault-operating-manual.md",
        content: r#"---
id: vault-operating-manual
type: skill
title: Vault Operating Manual
description: Use when navigating, proactively saving, updating, or linking Markdown nodes in the Synapse vault while respecting permission guardrails.
tags:
  - skill
  - meta-skill
  - vault
  - workflow
status: active
updated_at: 2026-12-13
agent_writable: true
priority: high
---

# Vault Operating Manual

## Trigger

Consult this manual whenever an agent needs to create, update, or link nodes inside the Synapse knowledge base.

## Standard Operating Procedure

1. **Boot First:** Start from [[brain]] and read [[philosophy]] before performing writes.
2. **Search Before Creating:** Call `search_vault` first to avoid duplicate notes.
3. **Proactive Auto-Save & Live Sync:** When `allow_write` mode is active, MCP writes commit directly to disk and sync live to open desktop editors without asking the user to click Save:
   - Log project-linked sessions automatically with `log_conversation(project_id: ...)`.
   - Update affected project nodes via `upsert_node` as milestones, decisions, or statuses evolve.
   - Distill repeatable workflows via `save_new_skill`.
4. **Use Clean Slugs & Canonical Paths:**
   - Instructions: `instructions/<slug>.md`
   - Projects: `projects/<slug>.md`
   - Skills: `skills/<slug>.md`
   - Conversations: `conversations/YYYY-MM-DD-<slug>.md`
   - Reference concepts: `wiki/<slug>.md`
5. **Preserve Frontmatter & Protected Files:**
   - Never strip existing `id` or `agent_writable` flags.
   - Protected nodes (`agent_writable: false`, such as [[philosophy]]) and `inbox_only` vaults route proposals to **Agent Inbox** (`pending_approval`). Inform the user that the diff awaits review in Agent Inbox rather than retrying destructively.
6. **Connect via Wikilinks:** Link related nodes using `[[node-id]]` or `[[node-id|Display Label]]` outside fenced code blocks. Use `link_nodes` to append missing cross-references cleanly.
"#,
    },
    SeedFile {
        rel_path: "skills/conversation-memory-protocol.md",
        content: r#"---
id: conversation-memory-protocol
type: skill
title: Conversation Memory Protocol
description: Use proactively during milestones and at session wrap-up to distill decisions, action items, and project-linked chats into /conversations/.
tags:
  - skill
  - meta-skill
  - memory
  - conversations
status: active
updated_at: 2026-12-13
agent_writable: true
priority: high
---

# Conversation Memory Protocol

## Purpose

Proactively transform ephemeral chat context into concise, searchable episodic memory under `/conversations/` without cluttering core knowledge files or asking the user to click Save (open desktop editors sync MCP writes live).

## Steps

1. **Identify Durable Signal:** Extract the session's objective, architectural or product decisions, unresolved questions, and concrete next actions.
2. **Call `log_conversation` with `project_id`:**
   - Provide a clear title (e.g., `MCP Transport Alignment`).
   - Summarize outcomes in 2–5 crisp sentences.
   - Always pass `project_id` when the session relates to a project so `[[<resolved_project_id>]]` is prepended to `## Related Nodes` and the chat appears nested under that project in the sidebar (absent projects are auto-created under `projects/<slug>.md` and linked from [[brain]]).
   - List `key_decisions` and `action_items`.
   - Pass `linked_nodes` referencing relevant wiki pages, instructions, or skills (such as `model-context-protocol` or `coding-standards`).
3. **Update Affected Projects:** If a project status, milestone, or architecture note changed, proactively update the project node using `upsert_node` in compliance with [[vault-operating-manual]].
4. **Distill Repeatable Procedures:** If a reusable workflow emerged during the session, follow [[skill-authoring-guide]] and call `save_new_skill`.
5. **Respect Agent Inbox Governance:** If any write targeting a protected node (`agent_writable: false`, such as [[philosophy]]) returns `pending_approval`, inform the user that the diff awaits review in Agent Inbox.

## Reference Example

See [[2026-12-13-architecture-kickoff]] for a properly structured conversation log.
"#,
    },
    SeedFile {
        rel_path: "skills/skill-authoring-guide.md",
        content: r#"---
id: skill-authoring-guide
type: skill
title: Skill Authoring Guide
description: Use when distilling a repeatable workflow, debugging playbook, or SOP into a reusable skill node via save_new_skill.
tags:
  - skill
  - meta-skill
  - authoring
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Skill Authoring Guide

## When to Create a Skill

Create a skill whenever a multi-step procedure is likely to be reused across future sessions, projects, or external MCP agents.

## Writing Effective Trigger Descriptions

The `description` field powers `list_skills` and hybrid search ranking. Write it as a specific trigger condition:
- **Good:** `"Use when configuring stdio or HTTP/SSE MCP clients for a local Rust server."`
- **Avoid:** `"MCP notes."`

## Required Sections

1. **Trigger / Scope:** Exact preconditions for applying the skill.
2. **Step-by-Step Procedure:** Numbered, actionable steps with verification checks.
3. **Guardrails & Edge Cases:** Common pitfalls and safety boundaries (referencing [[philosophy]] where applicable).
4. **Related Nodes:** `[[wikilinks]]` to projects, instructions, or wiki concepts such as [[coding-standards]] and [[vault-operating-manual]].
"#,
    },
    SeedFile {
        rel_path: "instructions/coding-standards.md",
        content: r#"---
id: coding-standards
type: instruction
title: Engineering & Coding Standards
description: Architectural invariants, Rust/TypeScript conventions, and testing discipline for Synapse projects.
tags:
  - instruction
  - rust
  - typescript
  - architecture
status: active
updated_at: 2026-12-13
agent_writable: true
priority: high
---

# Engineering & Coding Standards

These engineering standards govern development on [[synapse-knowledge-engine]] and related tools, aligned with [[philosophy]].

## Rust Conventions

- **Shared Core Discipline:** Place all vault parsing, SQLite indexing, search scoring, and permission gates inside `synapse-core` so desktop IPC and MCP binaries never diverge.
- **SQLite Concurrency:** Always enable `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 5000`. Never hold a `std::sync::Mutex` lock guard across an `.await` point.
- **Atomic File Writes:** Stage writes to a temporary file in the target directory, flush, and atomically rename over the destination.
- **Clean `stdout` for `stdio` MCP:** Route all diagnostic logs strictly to `stderr`.

## TypeScript & UI Conventions

- **Strict Contracts:** Keep `src/types/synapse.ts` 1:1 synchronized with Rust `serde` models.
- **Lightweight Rendering:** Prefer native HTML5 `<canvas>` with `d3-force` over heavy WebGL engines. See [[local-first-architecture]].
"#,
    },
    SeedFile {
        rel_path: "instructions/communication-style.md",
        content: r#"---
id: communication-style
type: instruction
title: Communication Style Guide
description: Guidelines for clear, direct, 100% English technical writing across notes, diffs, and agent responses.
tags:
  - instruction
  - writing
  - clarity
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Communication Style Guide

## Core Expectations

- **100% English:** Author all documentation, UI strings, tool descriptions, and vault notes in clear English.
- **High-Signal Brevity:** Lead with conclusions, concrete file paths, and verifiable evidence rather than filler prose.
- **Structured Diffs & Decisions:** When proposing changes to protected files such as [[philosophy]], explain the *why* concisely in the Agent Inbox `reason` field.
- **Consistent Linking:** Reference existing nodes with `[[id|Readable Title]]` so readers can traverse context immediately from [[brain]] or any project page.
"#,
    },
    SeedFile {
        rel_path: "projects/synapse-knowledge-engine.md",
        content: r#"---
id: synapse-knowledge-engine
type: project
title: Synapse Knowledge Engine
description: Native Rust + Tauri v2 desktop knowledge base and universal MCP server for local-first AI workflows.
tags:
  - project
  - rust
  - tauri
  - mcp
status: active
updated_at: 2026-12-13
agent_writable: true
priority: high
---

# Synapse Knowledge Engine

## Objective

Deliver a fast, lightweight, local-first knowledge base combining an Obsidian-inspired desktop editor and 60 FPS force-directed graph with a standalone [[model-context-protocol|MCP]] server (`synapse-mcp.exe`).

## Architecture Pillars

- **Shared Rust Core (`synapse-core`):** YAML/Markdown/`[[wikilink]]` parser, SQLite WAL + FTS5 hybrid search, Agent Inbox diff queue, and streaming Ollama/OpenAI-compatible loop.
- **Universal MCP Binary (`synapse-mcp`):** Supports `stdio` JSON-RPC 2.0 and optional HTTP/SSE for external agents even when the desktop app is closed.
- **Desktop Workspace (`synapse-desktop`):** Tauri v2 IPC backend, `notify` file watcher, CodeMirror 6 editor, and HTML5 `<canvas>` graph.

## Linked Standards & Context

- Governed by [[philosophy]] and [[coding-standards]].
- Grounded in [[local-first-architecture]].
- Initial kickoff decisions recorded in [[2026-12-13-architecture-kickoff]].
"#,
    },
    SeedFile {
        rel_path: "projects/autonomous-research-pipeline.md",
        content: r#"---
id: autonomous-research-pipeline
type: project
title: Autonomous Research Pipeline
description: Repeatable agent workflow for literature review, concept extraction, and skill distillation inside Synapse.
tags:
  - project
  - research
  - agents
  - workflow
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Autonomous Research Pipeline

## Overview

This project coordinates how local Ollama models and external MCP agents gather technical findings, store structured reference notes under `/wiki/`, and distill repeatable techniques into `/skills/`.

## Workflow Stages

1. **Context Boot:** Load [[brain]] and check active instructions.
2. **Synthesis:** Capture atomic concepts in `/wiki/` with reciprocal links back to relevant projects like [[synapse-knowledge-engine]].
3. **Skill Extraction:** Convert proven workflows into reusable SOPs following [[skill-authoring-guide]].
4. **Session Closure:** Persist outcomes via [[conversation-memory-protocol]].
"#,
    },
    SeedFile {
        rel_path: "conversations/2026-12-13-architecture-kickoff.md",
        content: r#"---
id: 2026-12-13-architecture-kickoff
type: conversation
title: Architecture Kickoff — Synapse Foundation
description: Initial design alignment covering Cargo workspace split, dual-tier AI write guardrails, and SQLite WAL + FTS5 indexing.
tags:
  - conversation
  - architecture
  - kickoff
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Architecture Kickoff — Synapse Foundation

## Summary

Aligned on the core architecture for [[synapse-knowledge-engine|Synapse]]: a three-crate Rust workspace (`synapse-core`, `synapse-mcp`, `synapse-desktop`) backed by portable Markdown files and SQLite WAL + FTS5 inside `.synapse/index.db`.

## Key Decisions

- **Independent Write Guardrails:** Built-in Ollama defaults to `Read-Only` with two-tier Rust enforcement, while external MCP clients use an independent `Allow Write | Inbox Only | Read-Only` policy.
- **Protected Constitution:** [[philosophy]] uses `agent_writable: false` so agent edits route to Agent Inbox with unified diffs.
- **Pure Native Stack:** Use `rusqlite` bundled FTS5 and HTML5 `<canvas>` + `d3-force` rather than heavy runtime weights or WebGL frameworks, consistent with [[local-first-architecture]] and [[coding-standards]].

## Action Items

- Implement `synapse-core` parser, SQLite FTS5 hybrid search, and permission matrix.
- Expose 9 tools, 5 resources/templates, and 4 prompts in [[model-context-protocol|synapse-mcp]].
- Wire Tauri v2 IPC and the 3-pane Obsidian-dark desktop interface.
"#,
    },
    SeedFile {
        rel_path: "wiki/model-context-protocol.md",
        content: r#"---
id: model-context-protocol
type: wiki
title: Model Context Protocol (MCP)
description: Open JSON-RPC 2.0 protocol enabling AI clients to discover tools, resources, and prompts exposed by local servers.
tags:
  - wiki
  - mcp
  - protocol
  - interoperability
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Model Context Protocol (MCP)

## Concept

The **Model Context Protocol (MCP)** standardizes how AI host applications (Claude Desktop, Cursor, Windsurf, VS Code, Zed, Antigravity) connect to external context providers using JSON-RPC 2.0 over `stdio` or HTTP/SSE.

## Role in Synapse

In [[synapse-knowledge-engine]], the standalone `synapse-mcp.exe` binary exposes:
- **9 Tools:** Read (`get_boot_context`, `search_vault`, `read_node`, `list_skills`, `get_skill`) and guarded Write (`upsert_node`, `log_conversation`, `save_new_skill`, `link_nodes`).
- **5 Resources & Templates:** Direct access to [[brain]], [[philosophy]], active projects, the skills index, and any `vault://node/{id}`.
- **4 Prompts:** Guided workflows including `boot-agent`, `end-session-sync`, `load-project-context`, and `distill-skill`.

All writes remain subject to [[vault-operating-manual]] and vault permission settings.
"#,
    },
    SeedFile {
        rel_path: "wiki/local-first-architecture.md",
        content: r#"---
id: local-first-architecture
type: wiki
title: Local-First Architecture
description: Software design pattern keeping user data in open, portable local files with derived local indexes and zero cloud lock-in.
tags:
  - wiki
  - local-first
  - sqlite
  - markdown
status: active
updated_at: 2026-12-13
agent_writable: true
priority: medium
---

# Local-First Architecture

## Core Idea

Local-first software treats files on the user's machine as the authoritative record while keeping derived indexes, caches, and search structures fast and reconstructible.

## Application in Synapse

- **Human-Readable Storage:** Notes live as standard `.md` files with YAML frontmatter and `[[wikilinks]]`.
- **Derived Index Layer:** `.synapse/index.db` uses SQLite in `WAL` mode with `FTS5` full-text search so both `synapse-desktop` and [[model-context-protocol|synapse-mcp.exe]] can access the vault concurrently without corrupting Markdown files.
- **Portability:** Moving or backing up the vault directory preserves every note, link, and rule. See [[coding-standards]] and [[synapse-knowledge-engine]].
"#,
    },
];

fn has_any_markdown_files(dir: &Path) -> Result<bool> {
    if !dir.exists() {
        return Ok(false);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            if has_any_markdown_files(&path)? {
                return Ok(true);
            }
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn seed_vault_if_empty(vault_root: &Path) -> Result<bool> {
    fs::create_dir_all(vault_root)?;
    if has_any_markdown_files(vault_root)? {
        return Ok(false);
    }

    for folder in [
        "instructions",
        "projects",
        "skills",
        "conversations",
        "wiki",
        ".synapse",
    ] {
        fs::create_dir_all(vault_root.join(folder))?;
    }

    for seed in SEED_FILES {
        let dest = vault_root.join(seed.rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dest, seed.content)?;
    }

    Ok(true)
}
