//! Desktop integration: system tray, close-to-tray and the window shown on launch.
//!
//! Closing the window only hides it (unless the user turned that off), so new mail keeps
//! notifying; the tray icon brings it back, starts a message, or quits.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

/// Launch argument added by the autostart entry: start hidden in the tray.
pub const MINIMIZED_ARG: &str = "--minimized";
const TRAY_ID: &str = "main";

struct CloseToTray(AtomicBool);

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_menu<R: Runtime>(app: &AppHandle<R>, open: &str, compose: &str, quit: &str) -> tauri::Result<Menu<R>> {
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", open, true, None::<&str>)?,
            &MenuItem::with_id(app, "compose", compose, true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", quit, true, None::<&str>)?,
        ],
    )
}

pub fn setup(app: &mut App) -> tauri::Result<()> {
    app.manage(CloseToTray(AtomicBool::new(true)));
    let menu = build_menu(app.handle(), "Open Mail", "New message", "Quit")?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Mail")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "compose" => {
                show_main_window(app);
                let _ = app.emit("tray-compose", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    // The window is created hidden so an autostart launch doesn't flash it on screen.
    if !std::env::args().any(|a| a == MINIMIZED_ARG) {
        show_main_window(app.handle());
    }
    Ok(())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.state::<CloseToTray>().0.load(Ordering::Relaxed) {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

#[tauri::command]
pub fn set_close_to_tray(app: AppHandle, enabled: bool) {
    app.state::<CloseToTray>().0.store(enabled, Ordering::Relaxed);
}

/// The tray is built before the webview knows the language, so it relabels it.
#[tauri::command]
pub fn set_tray_labels(app: AppHandle, open: String, compose: String, quit: String) -> Result<(), String> {
    let menu = build_menu(&app, &open, &compose, &quit).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Shown when pointing at the tray icon: "Mail · 3 unread".
#[tauri::command]
pub fn set_tray_tooltip(app: AppHandle, text: String) -> Result<(), String> {
    match app.tray_by_id(TRAY_ID) {
        Some(tray) => tray.set_tooltip(Some(text)).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}
