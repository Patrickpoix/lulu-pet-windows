mod fullscreen;

use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[derive(Clone, Deserialize)]
struct ClientRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

struct ShellState {
    user_hidden: AtomicBool,
    fullscreen_hidden: AtomicBool,
    always_on_top: AtomicBool,
    last_passthrough: AtomicBool,
    interactive_rects: Mutex<Vec<ClientRect>>,
}

#[tauri::command]
fn set_cursor_passthrough(window: WebviewWindow, ignore: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_interactive_rects(
    state: tauri::State<Arc<ShellState>>,
    rects: Vec<ClientRect>,
) -> Result<(), String> {
    if let Ok(mut guard) = state.interactive_rects.lock() {
        *guard = rects;
    }
    Ok(())
}

#[tauri::command]
fn start_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_bounds(
    window: WebviewWindow,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    if let (Some(w), Some(h)) = (width, height) {
        let cw = w.clamp(160.0, 1400.0);
        let ch = h.clamp(160.0, 1200.0);
        window
            .set_size(tauri::LogicalSize::new(cw, ch))
            .map_err(|e| e.to_string())?;
    }
    if let (Some(px), Some(py)) = (x, y) {
        window
            .set_position(tauri::LogicalPosition::new(px, py))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_always_on_top(
    window: WebviewWindow,
    state: tauri::State<Arc<ShellState>>,
    on_top: bool,
) -> Result<(), String> {
    state.always_on_top.store(on_top, Ordering::Relaxed);
    window
        .set_always_on_top(on_top)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn hide_to_tray(window: WebviewWindow, state: tauri::State<Arc<ShellState>>) -> Result<(), String> {
    state.user_hidden.store(true, Ordering::Relaxed);
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg(windows)]
fn cursor_hits_interactive(window: &WebviewWindow, rects: &[ClientRect]) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    if rects.is_empty() {
        return true;
    }
    let mut pt = POINT { x: 0, y: 0 };
    unsafe {
        if GetCursorPos(&mut pt) == 0 {
            return true;
        }
    }
    let Ok(pos) = window.inner_position() else {
        return true;
    };
    let Ok(scale) = window.scale_factor() else {
        return true;
    };
    let lx = (pt.x - pos.x) as f64 / scale;
    let ly = (pt.y - pos.y) as f64 / scale;
    rects
        .iter()
        .any(|r| lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h)
}

#[cfg(not(windows))]
fn cursor_hits_interactive(_window: &WebviewWindow, _rects: &[ClientRect]) -> bool {
    true
}

fn toggle_visibility(window: &WebviewWindow, state: &ShellState) {
    let currently_hidden = state.user_hidden.load(Ordering::Relaxed);
    if currently_hidden {
        state.user_hidden.store(false, Ordering::Relaxed);
        state.fullscreen_hidden.store(false, Ordering::Relaxed);
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        state.user_hidden.store(true, Ordering::Relaxed);
        let _ = window.hide();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shell_state = Arc::new(ShellState {
        user_hidden: AtomicBool::new(false),
        fullscreen_hidden: AtomicBool::new(false),
        always_on_top: AtomicBool::new(false),
        last_passthrough: AtomicBool::new(false),
        interactive_rects: Mutex::new(Vec::new()),
    });
    let state_for_setup = shell_state.clone();

    tauri::Builder::default()
        .manage(shell_state.clone())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            set_cursor_passthrough,
            update_interactive_rects,
            start_drag,
            set_window_bounds,
            set_always_on_top,
            hide_to_tray,
            quit_app
        ])
        .setup(move |app| {
            let main_win = app
                .get_webview_window("main")
                .expect("main window must exist");

            // Place initial window near bottom-right of primary monitor work area
            if let Ok(Some(monitor)) = main_win.primary_monitor() {
                let scale = monitor.scale_factor();
                let size = monitor.size();
                let win_w = (440.0 * scale) as i32;
                let win_h = (460.0 * scale) as i32;
                let margin = (28.0 * scale) as i32;
                let x = (size.width as i32 - win_w - margin).max(0);
                let y = (size.height as i32 - win_h - (64.0 * scale) as i32).max(0);
                let _ = main_win.set_position(tauri::PhysicalPosition::new(x, y));
            }

            // System tray menu
            let item_toggle = MenuItem::with_id(app, "toggle", "显示 / 隐藏 (Ctrl+Alt+L)", true, None::<&str>)?;
            let item_compose = MenuItem::with_id(app, "compose", "打开传话面板 (Ctrl+Alt+M)", true, None::<&str>)?;
            let item_ontop = MenuItem::with_id(app, "ontop", "切换置顶", true, None::<&str>)?;
            let item_autostart = MenuItem::with_id(app, "autostart", "切换开机自启", true, None::<&str>)?;
            let item_quit = MenuItem::with_id(app, "quit", "退出噜噜桌宠", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&item_toggle, &item_compose, &item_ontop, &item_autostart, &item_quit],
            )?;

            let state_tray = state_for_setup.clone();
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("噜噜桌宠 LuluPet")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "toggle" => {
                        if let Some(w) = app.get_webview_window("main") {
                            toggle_visibility(&w, &state_tray);
                        }
                    }
                    "compose" => {
                        if let Some(w) = app.get_webview_window("main") {
                            state_tray.user_hidden.store(false, Ordering::Relaxed);
                            let _ = w.show();
                            let _ = w.set_focus();
                            let _ = w.emit("lulu:open-compose", ());
                        }
                    }
                    "ontop" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let next = !state_tray.always_on_top.load(Ordering::Relaxed);
                            state_tray.always_on_top.store(next, Ordering::Relaxed);
                            let _ = w.set_always_on_top(next);
                        }
                    }
                    "autostart" => {
                        let autolaunch = app.autolaunch();
                        if let Ok(enabled) = autolaunch.is_enabled() {
                            let _ = if enabled {
                                autolaunch.disable()
                            } else {
                                autolaunch.enable()
                            };
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            // Global shortcuts: Ctrl+Alt+L (toggle), Ctrl+Alt+M (compose)
            let shortcut_toggle = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyL);
            let shortcut_compose = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyM);
            let state_sc = state_for_setup.clone();
            let handle_sc = app.handle().clone();
            let _ = app.global_shortcut().on_shortcut(shortcut_toggle, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    if let Some(w) = handle_sc.get_webview_window("main") {
                        toggle_visibility(&w, &state_sc);
                    }
                }
            });
            let state_sc2 = state_for_setup.clone();
            let handle_sc2 = app.handle().clone();
            let _ = app.global_shortcut().on_shortcut(shortcut_compose, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    if let Some(w) = handle_sc2.get_webview_window("main") {
                        state_sc2.user_hidden.store(false, Ordering::Relaxed);
                        let _ = w.show();
                        let _ = w.set_focus();
                        let _ = w.emit("lulu:open-compose", ());
                    }
                }
            });

            // System-level cursor hit-testing loop (50ms) so transparent areas pass clicks through
            // AND moving cursor back onto the pet restores clickability reliably.
            let handle_hit = app.handle().clone();
            let state_hit = state_for_setup.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(50));
                if state_hit.user_hidden.load(Ordering::Relaxed)
                    || state_hit.fullscreen_hidden.load(Ordering::Relaxed)
                {
                    continue;
                }
                let Some(w) = handle_hit.get_webview_window("main") else {
                    continue;
                };
                let rects = state_hit
                    .interactive_rects
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let should_ignore = !cursor_hits_interactive(&w, &rects);
                let prev = state_hit.last_passthrough.load(Ordering::Relaxed);
                if should_ignore != prev {
                    state_hit.last_passthrough.store(should_ignore, Ordering::Relaxed);
                    let _ = w.set_ignore_cursor_events(should_ignore);
                }
            });

            // Lightweight fullscreen auto-hide watcher (1.5s interval to protect laptop battery)
            let handle_fs = app.handle().clone();
            let state_fs = state_for_setup.clone();
            #[cfg(windows)]
            let own_hwnd = main_win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
            #[cfg(not(windows))]
            let own_hwnd = 0isize;

            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(1500));
                if state_fs.user_hidden.load(Ordering::Relaxed) {
                    continue;
                }
                let fs_active = fullscreen::is_other_app_fullscreen(own_hwnd);
                let was_hidden = state_fs.fullscreen_hidden.load(Ordering::Relaxed);
                if fs_active && !was_hidden {
                    state_fs.fullscreen_hidden.store(true, Ordering::Relaxed);
                    if let Some(w) = handle_fs.get_webview_window("main") {
                        let _ = w.hide();
                    }
                } else if !fs_active && was_hidden {
                    state_fs.fullscreen_hidden.store(false, Ordering::Relaxed);
                    if let Some(w) = handle_fs.get_webview_window("main") {
                        let _ = w.show();
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LuluPet Windows");
}
