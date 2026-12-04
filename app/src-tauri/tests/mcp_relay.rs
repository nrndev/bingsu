//! P9.8: `bingsu --mcp` end to end, against a temporary BINGSU_DATA_DIR, the way an AI app runs it.
use bingsu_lib::{db::Db, mcp};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::Ordering;

#[test]
fn an_ai_app_reads_bingsu_through_the_relay() {
    let dir = std::env::temp_dir().join(format!("bingsu-relay-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db = Db::open(&dir.join("bingsu.db")).unwrap();
    let id = db.create_meeting("Launch plan").unwrap();
    db.add_line(id, "them", 3_000, 5_000, "We ship on Friday.").unwrap();
    db.finish_meeting(id, None).unwrap();
    mcp::serve(Arc::new(db), &dir.join("mcp.sock")).unwrap();

    let mut relay = Command::new(env!("CARGO_BIN_EXE_bingsu"))
        .arg("--mcp")
        .env("BINGSU_DATA_DIR", &dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = relay.stdin.take().unwrap();
    let mut stdout = BufReader::new(relay.stdout.take().unwrap());
    let mut ask = |msg: &str| {
        writeln!(stdin, "{msg}").unwrap();
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        serde_json::from_str::<serde_json::Value>(&line).unwrap()
    };
    let init = ask(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"test-app"},"capabilities":{}}}"#);
    assert_eq!(init["result"]["serverInfo"]["name"], "bingsu");
    assert_eq!(mcp::clients(), ["test-app"]);

    let call = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_transcript","arguments":{"id":1}}}"#;
    assert_eq!(ask(call)["result"]["content"][0]["text"], mcp::OFF);
    mcp::ON.store(true, Ordering::Relaxed);
    assert_eq!(ask(call)["result"]["content"][0]["text"], "[00:03] Them: We ship on Friday.");

    drop(stdin);
    assert!(relay.wait().unwrap().success());
    let _ = std::fs::remove_dir_all(dir);
}
