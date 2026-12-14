use std::env;
use synapse_core::VaultService;

fn main() {
    let target = env::args()
        .nth(1)
        .unwrap_or_else(|| r"d:\synapse\vault".to_string());
    let svc = VaultService::open(&target).expect("Failed to open/seed vault");
    let info = svc.get_vault_info().expect("Failed to inspect vault info");
    println!(
        "Vault '{}' initialized at {} ({} nodes, {} pending inbox items)",
        info.name, info.path, info.node_count, info.pending_inbox_count
    );
}
