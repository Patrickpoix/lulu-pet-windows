#[cfg(windows)]
use std::ffi::OsString;
#[cfg(windows)]
use std::os::windows::ffi::OsStringExt;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{HWND, RECT};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW, IsWindowVisible,
};

#[cfg(windows)]
fn wide_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    OsString::from_wide(&buf[..len])
        .to_string_lossy()
        .into_owned()
}

/// Returns true when another application (video player, game, screen share) is truly fullscreen,
/// explicitly ignoring desktop shell windows, taskbar, and top hardware status bars (e.g. YASB).
#[cfg(windows)]
pub fn is_other_app_fullscreen(own_hwnd: isize) -> bool {
    unsafe {
        let fg: HWND = GetForegroundWindow();
        if fg.is_null() || (fg as isize) == own_hwnd || IsWindowVisible(fg) == 0 {
            return false;
        }

        let mut class_buf = [0u16; 256];
        let _ = GetClassNameW(fg, class_buf.as_mut_ptr(), class_buf.len() as i32);
        let class_name = wide_to_string(&class_buf);

        // Ignore desktop wallpaper, taskbar, and system shell overlays
        const IGNORED_CLASSES: &[&str] = &[
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "Windows.UI.Core.CoreWindow",
            "NotifyIconOverflowWindow",
        ];
        if IGNORED_CLASSES.iter().any(|c| c.eq_ignore_ascii_case(&class_name)) {
            return false;
        }

        let mut title_buf = [0u16; 256];
        let _ = GetWindowTextW(fg, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let title = wide_to_string(&title_buf).to_ascii_lowercase();
        if title.contains("yasb") || title.contains("噜噜桌宠") {
            return false;
        }

        let mut win_rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(fg, &mut win_rect) == 0 {
            return false;
        }

        let monitor = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return false;
        }
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rcWork: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dwFlags: 0,
        };
        if GetMonitorInfoW(monitor, &mut mi) == 0 {
            return false;
        }

        let mon_w = (mi.rcMonitor.right - mi.rcMonitor.left).max(1);
        let mon_h = (mi.rcMonitor.bottom - mi.rcMonitor.top).max(1);
        let win_w = win_rect.right - win_rect.left;
        let win_h = win_rect.bottom - win_rect.top;

        // Must cover >= 98% of both monitor width and height (excludes top bars like YASB)
        win_w * 100 >= mon_w * 98 && win_h * 100 >= mon_h * 98
    }
}

#[cfg(not(windows))]
pub fn is_other_app_fullscreen(_own_hwnd: isize) -> bool {
    false
}
