//! What's on screen, on each OS: the app in front (History's "Into Slack") and the titles of an app's
//! windows (a browser tab that's a call). Only ever read, never changed, and it needs no permission.
//! On Linux it reads X11, so under Wayland only apps running through XWayland are seen.

/// A process name without its folder or `.exe`, in lower case: `C:\…\Zoom.exe` → `zoom`.
pub fn exe_stem(path: &str) -> String {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path).to_lowercase();
    file.strip_suffix(".exe").map(str::to_string).unwrap_or(file)
}

/// The name people know an app by, from its process name: `msedge` → Edge, `code` → VS Code.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn pretty(exe: &str) -> String {
    let known = match exe {
        "msedge" | "microsoft-edge" => "Edge",
        "chrome" | "google-chrome" => "Chrome",
        "firefox" | "firefox-bin" | "firefox-esr" => "Firefox",
        "code" => "VS Code",
        "winword" => "Word",
        "excel" => "Excel",
        "powerpnt" => "PowerPoint",
        "outlook" | "olk" => "Outlook",
        "ms-teams" | "msteams" | "teams" | "teams-for-linux" => "Teams",
        "windowsterminal" | "gnome-terminal-server" | "konsole" => "Terminal",
        "explorer" => "File Explorer",
        "nautilus" => "Files",
        "gedit" | "gnome-text-editor" => "Text Editor",
        _ => "",
    };
    if !known.is_empty() {
        return known.into();
    }
    let mut c = exe.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

/// The app in front, by name; None for Bingsu itself or when it can't be told.
pub fn front_app() -> Option<String> {
    let name = front()?;
    (!name.is_empty() && name != "Bingsu" && name != "bingsu").then_some(name)
}

/// The titles of the windows of any of these processes (lower-case names, as `exe_stem` gives).
#[cfg(any(windows, target_os = "linux"))]
pub fn titles_of(exes: &[&str]) -> Vec<String> {
    windows().into_iter().filter(|(exe, _)| exes.contains(&exe.as_str())).map(|(_, t)| t).collect()
}

/// `lsappinfo` needs no permission.
#[cfg(target_os = "macos")]
fn front() -> Option<String> {
    let run = |args: &[&str]| std::process::Command::new("/usr/bin/lsappinfo").args(args).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let asn = run(&["front"])?;
    let out = run(&["info", "-only", "name", &asn])?;
    Some(out.split_once('=')?.1.trim().trim_matches('"').to_string())
}

#[cfg(windows)]
fn front() -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    // SAFETY: plain Win32 queries; a null window gives pid 0, which has no name.
    let pid = unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
        pid
    };
    win::exe_of(pid).map(|e| pretty(&e))
}

#[cfg(windows)]
fn windows() -> Vec<(String, String)> {
    win::top_windows()
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible};
    use windows_sys::core::BOOL;

    pub fn exe_of(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        // SAFETY: the handle is checked, used once and closed.
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut n);
            CloseHandle(h);
            (ok != 0).then(|| super::exe_stem(&String::from_utf16_lossy(&buf[..n as usize])))
        }
    }

    /// Every visible top-level window with a title, as (process name, title).
    pub fn top_windows() -> Vec<(String, String)> {
        unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
            // SAFETY: lparam is the Vec passed to EnumWindows below, alive for the whole call.
            let out = unsafe { &mut *(lparam as *mut Vec<(String, String)>) };
            let mut buf = [0u16; 512];
            let n = unsafe { if IsWindowVisible(hwnd) == 0 { 0 } else { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) } };
            if n > 0 {
                let mut pid = 0u32;
                unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
                if let Some(exe) = exe_of(pid) {
                    out.push((exe, String::from_utf16_lossy(&buf[..n as usize])));
                }
            }
            1
        }
        let mut out: Vec<(String, String)> = vec![];
        // SAFETY: the callback only touches `out` through lparam, during this call.
        unsafe { EnumWindows(Some(each), &mut out as *mut _ as LPARAM) };
        out
    }
}

#[cfg(target_os = "linux")]
fn front() -> Option<String> {
    let (conn, root) = x11::connect()?;
    let active = x11::atom(&conn, b"_NET_ACTIVE_WINDOW")?;
    let w = x11::cardinal(&conn, root, active, x11rb::protocol::xproto::AtomEnum::WINDOW.into())?;
    let pid = x11::pid(&conn, w)?;
    let exe = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    Some(pretty(&exe.trim().to_lowercase()))
}

#[cfg(target_os = "linux")]
fn windows() -> Vec<(String, String)> {
    x11::client_windows().unwrap_or_default()
}

#[cfg(target_os = "linux")]
mod x11 {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ConnectionExt, Window};
    use x11rb::rust_connection::RustConnection;

    pub fn connect() -> Option<(RustConnection, Window)> {
        let (conn, screen) = x11rb::connect(None).ok()?;
        let root = conn.setup().roots.get(screen)?.root;
        Some((conn, root))
    }

    pub fn atom(conn: &RustConnection, name: &[u8]) -> Option<u32> {
        Some(conn.intern_atom(false, name).ok()?.reply().ok()?.atom)
    }

    /// The first 32-bit value of a property.
    pub fn cardinal(conn: &RustConnection, w: Window, prop: u32, kind: u32) -> Option<u32> {
        conn.get_property(false, w, prop, kind, 0, 1).ok()?.reply().ok()?.value32()?.next()
    }

    pub fn pid(conn: &RustConnection, w: Window) -> Option<u32> {
        cardinal(conn, w, atom(conn, b"_NET_WM_PID")?, AtomEnum::CARDINAL.into())
    }

    /// The window manager's list of app windows, as (process name, title).
    pub fn client_windows() -> Option<Vec<(String, String)>> {
        let (conn, root) = connect()?;
        let list = atom(&conn, b"_NET_CLIENT_LIST")?;
        let (name, utf8) = (atom(&conn, b"_NET_WM_NAME")?, atom(&conn, b"UTF8_STRING")?);
        let ids: Vec<u32> = conn.get_property(false, root, list, AtomEnum::WINDOW, 0, 4096).ok()?.reply().ok()?.value32()?.collect();
        Some(
            ids.into_iter()
                .filter_map(|w| {
                    let pid = pid(&conn, w)?;
                    let title = conn.get_property(false, w, name, utf8, 0, 1024).ok()?.reply().ok()?.value;
                    let exe = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
                    Some((exe.trim().to_lowercase(), String::from_utf8_lossy(&title).into_owned()))
                })
                .collect(),
        )
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn front() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_names_and_their_display_names() {
        assert_eq!(exe_stem(r"C:\Program Files\Zoom\bin\Zoom.exe"), "zoom");
        assert_eq!(exe_stem("/usr/lib/slack/slack"), "slack");
        assert_eq!(exe_stem("chrome"), "chrome");
        assert_eq!(pretty("msedge"), "Edge");
        assert_eq!(pretty("slack"), "Slack");
        assert_eq!(pretty(""), "");
    }
}
