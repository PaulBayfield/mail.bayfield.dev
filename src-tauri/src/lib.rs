//! Mail's desktop app: the same interface as the web, connected to the user's own server.
//!
//! - `session`: signing in through the browser; the token lives in the OS credential store.
//! - `proxy`: the webview's API calls, uploads and downloads, with the session attached.
//! - `live`: the server's event stream.
//! - `shell`: the tray and the window.

mod live;
mod prefs;
mod proxy;
mod session;
mod shell;

use session::Session;
use std::sync::{Mutex, RwLock};
use std::time::Duration;
use tauri::Manager;

pub(crate) struct AppState {
    session: RwLock<Option<Session>>,
    /// Shared so API calls reuse connections.
    client: reqwest::Client,
    live: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl AppState {
    fn session(&self) -> Option<Session> {
        self.session.read().ok()?.clone()
    }

    fn set_session(&self, session: Option<Session>) {
        if let Ok(mut s) = self.session.write() {
            *s = session;
        }
    }
}

pub(crate) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Said once for the whole app: the updater brings a second TLS library, and there must be no doubt
/// which one is used.
pub(crate) fn use_post_quantum_tls() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use_post_quantum_tls();
    let client = reqwest::Client::builder()
        // Shown in Settings → Security.
        .user_agent(format!("Mail-Desktop/{} ({})", env!("CARGO_PKG_VERSION"), std::env::consts::OS))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(75))
        // The session must not follow a redirect to somewhere else.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("error while building the HTTP client");

    tauri::Builder::default()
        // Must come first: a second launch (e.g. from the Start menu while the app sits in the
        // tray) just brings the running window back.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| shell::show_main_window(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![shell::MINIMIZED_ARG])))
        .plugin(tauri_plugin_process::init())
        // Installs the signed artifacts of the GitHub releases over the current version.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState { session: RwLock::new(session::load()), client, live: Mutex::new(None) })
        .register_asynchronous_uri_scheme_protocol("mail", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move { responder.respond(proxy::forward(app, request).await) });
        })
        .setup(|app| {
            if app.state::<AppState>().session().is_some() {
                live::start(app.handle());
            }
            Ok(shell::setup(app)?)
        })
        .on_window_event(shell::on_window_event)
        .invoke_handler(tauri::generate_handler![
            session::session_server,
            session::sign_in,
            session::cancel_sign_in,
            session::sign_out,
            proxy::upload_file,
            proxy::save_file,
            prefs::prefs_token_get,
            prefs::prefs_token_set,
            prefs::prefs_computer_name,
            shell::set_close_to_tray,
            shell::set_tray_labels,
            shell::set_tray_tooltip
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn post_quantum_first() {
        let groups = rustls::crypto::aws_lc_rs::default_provider().kx_groups;
        assert_eq!(groups[0].name(), rustls::NamedGroup::X25519MLKEM768);
    }
}
