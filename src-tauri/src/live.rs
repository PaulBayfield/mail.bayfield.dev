//! Live updates: the server's event stream, read here (a webview's EventSource can't send the
//! session) and passed on to the webview as `live` events. Reconnects by itself.

use crate::AppState;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub fn stop(app: &AppHandle) {
    if let Some(task) = app.state::<AppState>().live.lock().ok().and_then(|mut l| l.take()) {
        task.abort();
    }
}

pub fn start(app: &AppHandle) {
    stop(app);
    let handle = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        loop {
            if let Err(status) = connect(&handle).await {
                // Signed out: the webview finds out from its next request.
                if status == Some(401) {
                    let _ = handle.emit("live-ready", ());
                    return;
                }
            }
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
    });
    if let Ok(mut live) = app.state::<AppState>().live.lock() {
        *live = Some(task);
    }
}

/// Reads the stream until it ends. The server says something every 25 seconds, and the client's
/// read timeout ends a connection that died in silence (the computer slept).
async fn connect(app: &AppHandle) -> Result<(), Option<u16>> {
    let state = app.state::<AppState>();
    let session = state.session().ok_or(Some(401))?;
    let mut res = state
        .client
        .get(format!("{}/api/app/events", session.server))
        .bearer_auth(&session.token)
        .header("accept", "text/event-stream")
        .send()
        .await
        .map_err(|_| None)?;
    if !res.status().is_success() {
        return Err(Some(res.status().as_u16()));
    }
    let mut buffer: Vec<u8> = Vec::new();
    let mut event = String::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| None)? {
        buffer.extend_from_slice(&chunk);
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end();
            if let Some(name) = line.strip_prefix("event:") {
                event = name.trim().to_owned();
            } else if let Some(data) = line.strip_prefix("data:") {
                match event.as_str() {
                    "ready" => _ = app.emit("live-ready", ()),
                    "update" => _ = app.emit("live", data.trim()),
                    _ => {}
                }
            }
        }
    }
    Ok(())
}
