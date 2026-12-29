//! Signing in to the user's Mail server.
//!
//! The browser opens the server's `/api/auth/desktop`, where the user signs in as on the web; it
//! comes back to a loopback port with a one-time code, exchanged (PKCE) for a session token. The
//! token stays here and in the OS credential store: the webview never sees it.

use crate::{AppState, err, live};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

const KEYRING_SERVICE: &str = "dev.bayfield.mail";
const KEYRING_USER: &str = "session";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    /// e.g. `https://mail.example.com`, no trailing slash.
    pub server: String,
    pub token: String,
}

/// Each sign-in cancels the one before (its browser tab was closed, say).
static ATTEMPT: AtomicU64 = AtomicU64::new(0);

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(err)
}

pub fn load() -> Option<Session> {
    serde_json::from_str(&entry().ok()?.get_password().ok()?).ok()
}

fn random_b64(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// The server's origin. HTTPS only, except on this computer: the token would travel in the clear.
pub fn normalize_server(address: &str) -> Result<String, String> {
    let address = address.trim();
    let with_scheme = if address.contains("://") { address.to_owned() } else { format!("https://{address}") };
    let url = url::Url::parse(&with_scheme).map_err(|_| "This address isn't valid".to_owned())?;
    let host = url.host_str().ok_or("This address isn't valid")?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("The address must start with https://".into());
    }
    Ok(url.origin().ascii_serialization())
}

/// Blocks until the server sends the browser back to the loopback listener.
fn wait_for_code(listener: TcpListener, expected_state: &str, attempt: u64) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(err)?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        if ATTEMPT.load(Ordering::Relaxed) != attempt {
            return Err("Sign-in cancelled".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(code) = handle_redirect(stream, expected_state) {
                    return Ok(code);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return Err("Sign-in timed out".into());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(err(e)),
        }
    }
}

/// `None` for anything but our own redirect (`/favicon.ico`, another program poking at the port).
fn handle_redirect(mut stream: TcpStream, expected_state: &str) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut line = String::new();
    BufReader::new(&stream).read_line(&mut line).ok()?;
    let url = url::Url::parse(&format!("http://127.0.0.1{}", line.split_whitespace().nth(1)?)).ok()?;
    let param = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if param("state").as_deref() != Some(expected_state) || param("code").is_none() {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return None;
    }
    let body = "<!doctype html><meta charset=utf-8><title>Mail</title>\
        <body style=\"font-family:system-ui;display:grid;place-items:center;height:90vh;color:#37352f\">\
        <p>You're signed in. You can close this tab and return to Mail.</p>";
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    param("code")
}

/// The server this computer is signed in to, if any.
#[tauri::command]
pub fn session_server(state: State<'_, AppState>) -> Option<String> {
    state.session()?.server.into()
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, state: State<'_, AppState>, server: String) -> Result<String, String> {
    let server = normalize_server(&server)?;
    let attempt = ATTEMPT.fetch_add(1, Ordering::Relaxed) + 1;

    // Before opening the browser on a wrong address.
    let health = state.client.get(format!("{server}/api/health")).timeout(Duration::from_secs(10)).send().await;
    if !health.is_ok_and(|r| r.status().is_success()) {
        return Err(format!("No Mail server answers at {server}"));
    }

    let listener = TcpListener::bind("127.0.0.1:0").map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port().to_string();
    let verifier = random_b64(32);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let nonce = random_b64(16);
    let url = url::Url::parse_with_params(
        &format!("{server}/api/auth/desktop"),
        &[("port", port.as_str()), ("state", nonce.as_str()), ("challenge", challenge.as_str())],
    )
    .map_err(err)?;
    app.opener().open_url(url.as_str(), None::<&str>).map_err(err)?;

    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &nonce, attempt)).await.map_err(err)??;

    #[derive(Deserialize)]
    struct Token {
        token: String,
    }
    let res = state
        .client
        .post(format!("{server}/api/auth/desktop/token"))
        .json(&serde_json::json!({ "code": code, "verifier": verifier }))
        .send()
        .await
        .map_err(|e| format!("Can't reach the server: {e}"))?;
    if !res.status().is_success() {
        let body: serde_json::Value = res.json().await.unwrap_or_default();
        return Err(body["error"].as_str().unwrap_or("The sign-in failed").to_owned());
    }
    let session = Session { server: server.clone(), token: res.json::<Token>().await.map_err(err)?.token };
    entry()?.set_password(&serde_json::to_string(&session).map_err(err)?).map_err(err)?;
    state.set_session(Some(session));
    live::start(&app);
    crate::shell::show_main_window(&app);
    Ok(server)
}

#[tauri::command]
pub fn cancel_sign_in() {
    ATTEMPT.fetch_add(1, Ordering::Relaxed);
}

/// Forgets the session here (the webview has ended it on the server, or the server did).
#[tauri::command]
pub fn sign_out(app: AppHandle) -> Result<(), String> {
    live::stop(&app);
    app.state::<AppState>().set_session(None);
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(err(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_server;

    #[test]
    fn server_addresses() {
        assert_eq!(normalize_server(" mail.example.com/ ").unwrap(), "https://mail.example.com");
        assert_eq!(normalize_server("https://mail.example.com:8443/inbox?x=1").unwrap(), "https://mail.example.com:8443");
        assert_eq!(normalize_server("http://localhost:1510").unwrap(), "http://localhost:1510");
        assert!(normalize_server("http://mail.example.com").is_err());
        assert!(normalize_server("file:///etc/passwd").is_err());
        assert!(normalize_server("").is_err());
    }
}
