# Synapse — Local-First AI Agent Knowledge Base

**Synapse** is a lightweight, native **local-first desktop Knowledge Base** (inspired by Obsidian) and **universal Model Context Protocol (`synapse-mcp`)** server built with **Rust, Tauri v2, SQLite (WAL + FTS5), React, CodeMirror 6, and a 60 FPS HTML5 Canvas Force Graph**.

Instead of repeating project context, coding standards, and procedures in every AI chat, Synapse gives any MCP-compatible agent (Claude Desktop, Cursor, Windsurf, Claude Code, VS Code, Zed, Antigravity) and a built-in **Local AI (Ollama / OpenAI-compatible)** assistant a shared, graph-connected Markdown memory on disk.

---

## Key Features

- **Portable Local-First Markdown Vault:** Clean `.md` files with standardized YAML frontmatter and bidirectional `[[wikilinks]]` (`[[id|Alias]]`). The SQLite WAL index (`index.db`) and settings (`settings.json`) live inside `<vault>/.synapse/`.
- **User Workspace vs. Agent Knowledge Sidebar:**
  - **User Workspace (top, no `/`):** Expandable **Projects** showing bidirectionally linked **Chats** sorted newest-first, plus **Unlinked Chats**.
  - **Agent Knowledge (bottom, with `/`):** Pinned **Core** (`brain.md`, `philosophy.md`) and **`/skills`**, **`/instructions`**, **`/wiki`** with reference counts.
- **Universal Standalone MCP Server (`synapse-mcp`):**
  - Supports **`stdio` JSON-RPC 2.0** (works even when the desktop GUI is closed) and optional **HTTP/SSE** (`--http 127.0.0.1:3845`).
  - Exposes **9 tools** (5 read, 4 write including project-aware `log_conversation`), **5 `vault://` resources/templates**, and **4 workflow prompts** (`boot-agent`, `end-session-sync`, `load-project-context`, `distill-skill`).
  - Built-in **MCP Hub** in the UI with 1-click config copy and safe **Auto-Connect** (`.bak` backup + JSON merge).
- **Proactive Auto-Save & Live Editor Sync:** External MCP updates immediately refresh open notes in CodeMirror 6 (`Synced via MCP`) without manual Save clicks, while `agent_writable: false` files (such as `philosophy.md`) route proposals to **Agent Inbox** with a red/green diff viewer (`Approve`, `Edit & Approve`, `Reject`).
- **Built-in Local AI (Ollama / LM Studio):** Native streaming tool-calling loop defaulting to **`🔒 Read-Only`** (two-tier Rust protection) with a prominent **`✏️ Vault Edit: ON`** toggle in the header and Quick Actions.
- **60 FPS Obsidian-Style Force Graph:** Interactive Global (`Ctrl+G`) and Local (1–3 hops) Canvas graph with hover neighbor highlighting, zoom-based text fade, pulsing Agent Inbox rings, 24h AI-activity halos, and live `Filters / Display / Forces` controls.
- **Wallpaper Engine Live Graph (`wallpaper/`):** Real-time 2D / 2.5D / 3D interactive desktop wallpaper synchronized live with Synapse Desktop and `synapse-mcp`, complete with color presets, synaptic edge pulses, AI-edit shockwaves, audio reactivity, a HUD clock/stats overlay, and an on-screen customization studio.

---

## Pre-Built Executables (`.exe`)

After building in release mode (or downloading from **GitHub Releases** if published there), the standalone Windows binaries are located at:

- **Desktop App:** `target/release/synapse-desktop.exe` *(self-contained with embedded frontend assets — no dev server required)*
- **Standalone MCP Server:** `target/release/synapse-mcp.exe`

> **Note:** `target/` and `vault/` are excluded in `.gitignore` so personal notes, chats, and build artifacts are not pushed to GitHub. When launching Synapse on a new machine or pointing to a fresh folder, it automatically seeds a starter vault (`brain.md`, `philosophy.md`, 3 meta-skills, and sample nodes).

---

## Quick Start & Usage

### 1. Launch the Desktop App
Run `target/release/synapse-desktop.exe` (or `npm run tauri dev` in development):
- **Choose or switch vaults:** Use the **Vault Switcher** in the top-left sidebar to open or initialize any folder on disk, or set the `SYNAPSE_VAULT` environment variable before launching:
  ```powershell
  $env:SYNAPSE_VAULT = "C:\path\to\your\vault"
  .\target\release\synapse-desktop.exe
  ```
- **Shortcuts:**
  - `Ctrl + K` — Quick Switcher (hybrid FTS5 + graph search)
  - `Ctrl + G` — Toggle Global Knowledge Graph
  - `Ctrl + Click` on `[[wikilink]]` — Open linked note (`Shift + Click` in Graph/Tree opens side-by-side split preview)
  - Type `[[` in the editor — Autocomplete vault nodes

### 2. Connect External AI Agents (MCP)
1. Click **MCP Hub** in the bottom-left footer of Synapse Desktop.
2. Select your client (**Claude Desktop**, **Cursor**, **Windsurf**, **Claude Code**, **VS Code**, **Zed**, **Antigravity**, or **HTTP/SSE**).
3. Click **Copy Config** (or **Auto-Connect** where supported).

Or run `synapse-mcp.exe` directly:
```powershell
# Standard stdio transport (used by MCP clients in the background)
.\target\release\synapse-mcp.exe --vault "C:\path\to\your\vault"

# Optional HTTP/SSE transport
.\target\release\synapse-mcp.exe --vault "C:\path\to\your\vault" --http 127.0.0.1:3845
```

### 3. Use Local AI (Ollama) & Agent Inbox
- Ensure [Ollama](https://ollama.com) is running locally (`http://127.0.0.1:11434`) and open the **Local AI** tab on the right.
- By default, Local AI runs in **`🔒 Read-Only`** mode so it can search and read without modifying files. Flip **`✏️ Vault Edit: ON`** when you want it to create/update notes or log conversations.
- Any proposed edit to a protected file (`agent_writable: false`, like `philosophy.md`) appears in the **Agent Inbox** tab with a unified diff to approve or reject.

### 4. Wallpaper Engine Live Graph *(Optional)*
- Run `wallpaper\install-to-wallpaper-engine.bat` on Windows to copy the pre-built web wallpaper (`wallpaper/`) into your Steam `wallpaper_engine\projects\myprojects\synapse-live-graph\` directory.
- Open **Wallpaper Engine** → **Installed** (or **Editor** → **My Projects**) and select **Synapse — Live Knowledge Graph**.
- While **Synapse Desktop** or `synapse-mcp --http` is running, the wallpaper automatically syncs your live graph, node changes, and AI activity. Use the on-screen **Edit** button (or press `Tab`) to open the customization studio, or configure properties directly in Wallpaper Engine's sidebar.

---

## Building from Source

### Prerequisites
- **Rust** (`stable` toolchain, e.g. `rustc >= 1.80`) + **C++ Build Tools** (Visual Studio 2022 MSVC on Windows)
- **WebView2 Runtime** (pre-installed on Windows 10/11)
- **Node.js** (`>= 20`) & **npm**
- **Ollama** *(optional, for Local AI & semantic embeddings)*

### Build Standalone Release Binaries

```bash
# 1. Install frontend dependencies & build production bundle (dist/)
npm install
npm run build

# 2. Build standalone desktop executable (MUST include --features custom-protocol to embed dist/)
cargo build --release -p synapse-desktop --features custom-protocol

# 3. Build standalone MCP server executable
cargo build --release -p synapse-mcp

# 4. (Optional) Rebuild the Wallpaper Engine bundle (wallpaper/)
npm run build:wallpaper
```

*(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd` instead of `npm`, and run Cargo from a Visual Studio Developer Prompt or after calling `vcvars64.bat`.)*

### Run Tests & Dev Mode

```bash
# Run all unit, integration, concurrency, and MCP stdio smoke tests
cargo test --workspace

# Run desktop app in hot-reload dev mode
npm run tauri dev -- -c crates/synapse-desktop/tauri.conf.json
```

---

## Architecture Overview

- **`crates/synapse-core`** — Shared Rust engine: `VaultService`, YAML/Markdown/`[[wikilink]]` parser, SQLite WAL + FTS5 BM25 + optional Ollama `/api/embed` RRF search, unified-diff Agent Inbox queue, streaming Ollama/OpenAI-compatible tool loop, and MCP Hub config exporter.
- **`crates/synapse-mcp`** — Standalone universal MCP server (`stdio` and optional `axum` HTTP/SSE) sharing `<vault>/.synapse/index.db` via SQLite WAL.
- **`crates/synapse-desktop`** — Tauri v2 backend with `notify` filesystem watcher and 25 IPC commands.
- **`src/`** — React + TypeScript + Tailwind CSS + CodeMirror 6 + custom `d3-force` Canvas graph frontend.
- **`wallpaper-src/` & `wallpaper/`** — Standalone TypeScript Canvas 2D/2.5D/3D force-graph web wallpaper for Wallpaper Engine with live HTTP sync and an on-screen customization studio.
