mod fullscreen;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

struct ShellState {
    user_hidden: AtomicBool,
    fullscreen_hidden: AtomicBool,
    always_on_top: AtomicBool,
}

#[tauri::command]
fn set_cursor_passthrough(window: WebviewWindow, ignore: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn start_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, on_top: bool) -> Result<(), String> {
    window
        .set_always_on_top(on_top)
        .map_err(|e| e.to_string())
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
        always_on_top: AtomicBool::new(true),
    });
    let state_for_setup = shell_state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            set_cursor_passthrough,
            start_drag,
            set_always_on_top
        ])
        .setup(move |app| {
            let main_win = app
                .get_webview_window("main")
                .expect("main window must exist");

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
