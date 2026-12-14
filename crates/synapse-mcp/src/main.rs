mod http_sse;
mod prompts;
mod protocol;
mod resources;
mod tools;

use anyhow::Context;
use clap::Parser;
use std::path::PathBuf;
use std::sync::Arc;
use synapse_core::VaultService;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::RwLock;

use crate::protocol::{handle_json_rpc_raw, McpState};

#[derive(Debug, Parser)]
#[command(
    name = "synapse-mcp",
    version,
    about = "Universal MCP Server for Synapse Knowledge Base (stdio and optional HTTP/SSE)"
)]
struct Cli {
    /// Path to the Synapse Markdown vault directory
    #[arg(long, default_value = r"d:\synapse\vault")]
    vault: PathBuf,

    /// Run MCP JSON-RPC 2.0 over stdin/stdout (default when --http is not specified)
    #[arg(long)]
    stdio: bool,

    /// Run optional local HTTP/SSE MCP server on <ADDR> (e.g. 127.0.0.1:3845)
    #[arg(long, value_name = "ADDR")]
    http: Option<String>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();

    eprintln!(
        "[synapse-mcp] opening vault at {}",
        cli.vault.to_string_lossy()
    );
    let vault = VaultService::open(&cli.vault)
        .with_context(|| format!("Failed to open Synapse vault at {}", cli.vault.display()))?;
    let state = McpState::new(Arc::new(RwLock::new(vault)));

    match (cli.stdio, cli.http) {
        (false, Some(addr)) => {
            http_sse::run_http_server(state, &addr).await?;
        }
        (true, Some(addr)) => {
            let http_state = state.clone();
            tokio::spawn(async move {
                if let Err(e) = http_sse::run_http_server(http_state, &addr).await {
                    eprintln!("[synapse-mcp] HTTP/SSE server error: {e}");
                }
            });
            run_stdio_loop(state).await?;
        }
        (_, None) => {
            run_stdio_loop(state).await?;
        }
    }

    Ok(())
}

async fn run_stdio_loop(state: McpState) -> anyhow::Result<()> {
    eprintln!("[synapse-mcp] ready on stdio (JSON-RPC 2.0)");
    let stdin = tokio::io::stdin();
    let mut reader = BufReader::new(stdin);
    let mut stdout = tokio::io::stdout();
    let mut line = String::new();

    loop {
        line.clear();
        let bytes_read = reader
            .read_line(&mut line)
            .await
            .context("Failed reading line from stdin")?;
        if bytes_read == 0 {
            break;
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(resp_val) = handle_json_rpc_raw(&state, trimmed).await {
            let serialized = serde_json::to_string(&resp_val)
                .context("Failed to serialize JSON-RPC response")?;
            stdout
                .write_all(serialized.as_bytes())
                .await
                .context("Failed writing JSON-RPC response to stdout")?;
            stdout
                .write_all(b"\n")
                .await
                .context("Failed writing newline to stdout")?;
            stdout
                .flush()
                .await
                .context("Failed flushing stdout")?;
        }
    }

    eprintln!("[synapse-mcp] stdin closed, shutting down");
    Ok(())
}
