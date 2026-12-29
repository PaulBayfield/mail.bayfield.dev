//! The webview's API calls: the `mail://` protocol forwards them to the server with the session
//! attached. The page never holds the token, there's no CORS to set up on the server, and pictures
//! and attachments load as they do on the web.

use crate::{AppState, err};
use percent_encoding::percent_decode_str;
use tauri::{AppHandle, Manager, State, http, ipc};
use tauri_plugin_opener::OpenerExt;

const RESPONSE_HEADERS: [&str; 5] = ["content-type", "content-disposition", "cache-control", "etag", "last-modified"];
const REQUEST_HEADERS: [&str; 2] = ["content-type", "accept"];

fn with_cors(builder: http::response::Builder) -> http::response::Builder {
    builder
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
        .header("Access-Control-Allow-Headers", "content-type, accept, authorization")
}

fn error_response(status: u16, message: &str) -> http::Response<Vec<u8>> {
    with_cors(http::Response::builder().status(status))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "error": message }).to_string().into_bytes())
        .unwrap_or_default()
}

pub async fn forward(app: AppHandle, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    if request.method() == http::Method::OPTIONS {
        return with_cors(http::Response::builder().status(204)).body(Vec::new()).unwrap_or_default();
    }
    let state = app.state::<AppState>();
    let Some(session) = state.session() else {
        return error_response(401, "Not signed in");
    };
    let path = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
    if !path.starts_with("/api/") {
        return error_response(404, "Not found");
    }
    let Ok(method) = reqwest::Method::from_bytes(request.method().as_str().as_bytes()) else {
        return error_response(400, "Unknown method");
    };
    let mut req = state.client.request(method, format!("{}{path}", session.server)).bearer_auth(&session.token);
    for name in REQUEST_HEADERS {
        if let Some(value) = request.headers().get(name) {
            req = req.header(name, value.as_bytes());
        }
    }
    let body = request.into_body();
    if !body.is_empty() {
        req = req.body(body);
    }
    match req.send().await {
        Ok(res) => {
            let mut builder = http::Response::builder().status(res.status().as_u16());
            for name in RESPONSE_HEADERS {
                if let Some(value) = res.headers().get(name) {
                    builder = builder.header(name, value.as_bytes());
                }
            }
            match res.bytes().await {
                Ok(bytes) => with_cors(builder).body(bytes.to_vec()).unwrap_or_default(),
                Err(e) => error_response(503, &e.to_string()),
            }
        }
        Err(e) => error_response(503, &format!("Can't reach the server: {e}")),
    }
}

/// Attaches a file to a draft. Not through the protocol: WebView2 drops the content of multipart
/// forms sent to custom protocols. The file is the message's raw body; its draft, name and type
/// are headers.
#[tauri::command]
pub async fn upload_file(state: State<'_, AppState>, request: ipc::Request<'_>) -> Result<serde_json::Value, String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file".into());
    };
    let header = |name: &str| {
        let raw = request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
        percent_decode_str(raw).decode_utf8_lossy().into_owned()
    };
    let draft = header("x-draft");
    if draft.is_empty() || !draft.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("Unknown draft".into());
    }
    let session = state.session().ok_or("Not signed in")?;
    let make = || reqwest::multipart::Part::bytes(bytes.clone()).file_name(header("x-name"));
    let part = make().mime_str(&header("x-type")).unwrap_or_else(|_| make());
    let res = state
        .client
        .post(format!("{}/api/app/drafts/{draft}/files", session.server))
        .bearer_auth(&session.token)
        .multipart(reqwest::multipart::Form::new().part("file", part))
        .send()
        .await
        .map_err(|e| format!("Can't reach the server: {e}"))?;
    let status = res.status();
    let body: serde_json::Value = res.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(body["error"].as_str().map(str::to_owned).unwrap_or_else(|| format!("Upload failed ({status})")));
    }
    Ok(body)
}

/// A name that stays inside the Downloads folder and that Windows accepts.
fn safe_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim_matches([' ', '.']);
    let stem = clean.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    let clean: String = clean.chars().take(150).collect();
    if clean.is_empty() { "file".into() } else if reserved { format!("_{clean}") } else { clean }
}

/// Saves an attachment in Downloads and shows it in its folder (never opens it).
#[tauri::command]
pub async fn save_file(app: AppHandle, state: State<'_, AppState>, path: String, name: String) -> Result<(), String> {
    if !path.starts_with("/api/app/messages/") {
        return Err("Not found".into());
    }
    let session = state.session().ok_or("Not signed in")?;
    let res = state.client.get(format!("{}{path}", session.server)).bearer_auth(&session.token).send().await.map_err(err)?;
    if !res.status().is_success() {
        let body: serde_json::Value = res.json().await.unwrap_or_default();
        return Err(body["error"].as_str().unwrap_or("The download failed").to_owned());
    }
    let bytes = res.bytes().await.map_err(err)?;
    let dir = app.path().download_dir().map_err(err)?;
    let name = safe_name(&name);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_owned(), format!(".{e}")),
        _ => (name.clone(), String::new()),
    };
    // Never over a file that's already there: "report (1).pdf".
    for n in 0..1000 {
        let target = dir.join(if n == 0 { name.clone() } else { format!("{stem} ({n}){ext}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&target) {
            Ok(mut file) => {
                std::io::Write::write_all(&mut file, &bytes).map_err(err)?;
                let _ = app.opener().reveal_item_in_dir(&target);
                return Ok(());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(err(e)),
        }
    }
    Err("Too many files with this name".into())
}

#[cfg(test)]
mod tests {
    use super::safe_name;

    #[test]
    fn file_names() {
        assert_eq!(safe_name("report.pdf"), "report.pdf");
        assert_eq!(safe_name("..\\..\\evil.exe"), "_.._evil.exe");
        assert_eq!(safe_name("a/b:c?.txt"), "a_b_c_.txt");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_name(" .. "), "file");
    }
}
