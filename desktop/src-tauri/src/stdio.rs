//! `--mcp-stdio`: the app's executable as an MCP server that a client starts
//! itself (Claude Desktop, and any client configured with a command). It
//! reads JSON-RPC messages, one per line, from standard input, hands each to
//! the running app's endpoint ([`crate::mcp`]) and writes the answers to
//! standard output, one per line. When the app is not running it starts it
//! and waits for it.

use std::io::{self, BufRead, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::mcp;

/// The bundle identifier of tauri.conf.json, which macOS starts the app by.
#[cfg(target_os = "macos")]
const IDENTIFIER: &str = "io.github.pfefferniels.keaton";
/// How long the app may take to listen after it was started.
const LAUNCH_WAIT: Duration = Duration::from_secs(40);

/// Posts one message to the endpoint at `port`; the answer's body, or none
/// (202, a notification). An error when nothing listens there, the answer
/// takes over three minutes or is no HTTP, and for any other status.
fn post(port: u16, body: &str) -> io::Result<Option<String>> {
    let mut stream = TcpStream::connect(("127.0.0.1", port))?;
    stream.set_read_timeout(Some(Duration::from_secs(180)))?;
    // HTTP/1.0: the server would send a long answer to a 1.1 request in chunks, which are not read here.
    write!(
        stream,
        "POST /mcp HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )?;
    let mut response = Vec::new();
    stream.read_to_end(&mut response)?;
    let text = String::from_utf8_lossy(&response);
    let (head, body) = text.split_once("\r\n\r\n").ok_or_else(|| io::Error::other("an answer without a body"))?;
    let status: u16 = head.split_whitespace().nth(1).and_then(|code| code.parse().ok()).ok_or_else(|| io::Error::other("an answer without a status"))?;
    match status {
        200 => Ok(Some(body.trim().to_owned())),
        202 => Ok(None),
        _ => Err(io::Error::other(format!("Keaton answered HTTP {status}"))),
    }
}

/// Starts the app, through Launch Services on macOS so that it is not this
/// process's child. It does not wait for it, nor tell whether it could.
fn launch() {
    #[cfg(target_os = "macos")]
    let started = std::process::Command::new("open").args(["-g", "-b", IDENTIFIER]).status().is_ok_and(|status| status.success());
    #[cfg(not(target_os = "macos"))]
    let started = false;
    if !started {
        if let Ok(exe) = std::env::current_exe() {
            let _ = std::process::Command::new(exe)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
        }
    }
}

/// Posts a message, starting the app first if nothing listens; an error when
/// the app does not within [`LAUNCH_WAIT`].
fn deliver(port: u16, body: &str) -> io::Result<Option<String>> {
    match post(port, body) {
        Err(err) if err.kind() == io::ErrorKind::ConnectionRefused => {
            launch();
            let started = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(250));
                match post(port, body) {
                    Err(err) if err.kind() == io::ErrorKind::ConnectionRefused => {
                        if started.elapsed() >= LAUNCH_WAIT {
                            return Err(io::Error::new(err.kind(), "the app does not listen; its MCP endpoint may be turned off"));
                        }
                    }
                    other => return other,
                }
            }
        }
        other => other,
    }
}

/// The answer to `line` when it could not be delivered for `err`, so that no
/// client waits for one in vain: an error for every request in it, or for a
/// line that is no JSON; `None` when it has only notifications.
fn failure(line: &str, err: &io::Error) -> Option<String> {
    let refused = |message: &Value| {
        let id = message.get("method").and(message.get("id")).filter(|id| !id.is_null())?;
        Some(mcp::error(Some(id.clone()), -32000, &format!("Keaton: {err}")))
    };
    match serde_json::from_str(line) {
        Ok(Value::Array(messages)) => {
            let answers: Vec<Value> = messages.iter().filter_map(refused).collect();
            (!answers.is_empty()).then(|| Value::Array(answers).to_string())
        }
        Ok(message) => refused(&message).map(|answer| answer.to_string()),
        Err(err) => Some(mcp::error(None, -32700, &format!("Parse error: {err}")).to_string()),
    }
}

/// Hands each line of `input` that is not blank to `deliver` and writes the
/// answers to `out`, a line each, until `input` ends or `out` is closed.
fn bridge(input: impl BufRead, mut out: impl Write, deliver: impl Fn(&str) -> io::Result<Option<String>>) {
    for line in input.lines() {
        let answer = match line {
            Ok(line) if line.trim().is_empty() => None,
            Ok(line) => deliver(&line).unwrap_or_else(|err| failure(&line, &err)),
            // The whole line has been read; the next may be in order.
            Err(err) if err.kind() == io::ErrorKind::InvalidData => {
                Some(mcp::error(None, -32700, "Parse error: the message is not UTF-8").to_string())
            }
            Err(_) => return,
        };
        if answer.is_some_and(|answer| writeln!(out, "{answer}").and_then(|()| out.flush()).is_err()) {
            return;
        }
    }
}

/// Runs the bridge until standard input ends or nobody reads standard
/// output; the process's exit code. A request that cannot be delivered is
/// answered with an error.
pub fn run() -> i32 {
    let port = mcp::port();
    bridge(io::stdin().lock(), io::stdout().lock(), |line| deliver(port, line));
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What the bridge writes for `input` when `deliver` answers.
    fn answers(input: &[u8], deliver: impl Fn(&str) -> io::Result<Option<String>>) -> Vec<Value> {
        let mut out = Vec::new();
        bridge(input, &mut out, deliver);
        String::from_utf8(out).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn answers_come_a_line_each_and_notifications_get_none() {
        let echo = |line: &str| Ok(line.contains("id").then(|| line.to_owned()));
        assert_eq!(answers(b"{\"id\":1}\n\n{\"n\":0}\r\n{\"id\":2}", echo), [json!({ "id": 1 }), json!({ "id": 2 })]);
    }

    #[test]
    fn every_request_is_answered_when_the_app_is_not_there() {
        let codes = |line: &str| -> Value {
            let pair = |answer: &Value| json!([answer["id"], answer["error"]["code"]]);
            answers(line.as_bytes(), |_| Err(io::Error::other("gone"))).iter().map(|a| match a {
                Value::Array(batch) => batch.iter().map(pair).collect(),
                answer => pair(answer),
            }).collect()
        };
        assert_eq!(codes(r#"{"id":"a","method":"m"}"#), json!([["a", -32000]]));
        assert_eq!(codes(r#"[{"id":1,"method":"m"},{"method":"n"},{"id":2,"method":"m"}]"#), json!([[[1, -32000], [2, -32000]]]));
        assert_eq!(codes(r#"{"method":"n"}"#), json!([]));
        assert_eq!(codes(r#"[{"method":"n"}]"#), json!([]));
        assert_eq!(codes("{"), json!([[null, -32700]]));
    }

    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_bridge() {
        let answers = answers(b"{\"method\":\"\xe9\",\"id\":1}\n{\"id\":2}\n", |line| Ok(Some(line.to_owned())));
        assert_eq!((&answers[0]["error"]["code"], &answers[1]), (&json!(-32700), &json!({ "id": 2 })));
    }

    /// The server sends what is longer than 32 kB in chunks to a client that can take them.
    #[test]
    fn a_long_answer_comes_whole() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let long = "x".repeat(100_000);
        let answer = long.clone();
        let serving = std::thread::spawn(move || server.recv().unwrap().respond(tiny_http::Response::from_string(answer)));
        assert_eq!(post(port, "{}").unwrap(), Some(long));
        serving.join().unwrap().unwrap();
    }
}
