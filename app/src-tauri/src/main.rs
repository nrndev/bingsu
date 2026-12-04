// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `bingsu --mcp` is the relay AI apps run (P9.6). It's checked before Tauri starts, so the
    // single-instance plugin never sees it.
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        std::process::exit(bingsu_lib::mcp::relay());
    }
    bingsu_lib::run()
}
