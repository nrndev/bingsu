// Which computer Bingsu is on, and the words and keys that change with it (Bingsu runs on Mac,
// Windows and Linux). The dev preview can pretend with ?os=windows or ?os=linux.
const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
const forced = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("os");

export type Os = "mac" | "windows" | "linux";
export const OS: Os = forced === "mac" || forced === "windows" || forced === "linux" ? forced : /Windows/.test(ua) ? "windows" : /Linux|X11/.test(ua) ? "linux" : "mac";
export const MAC = OS === "mac";
export const WINDOWS = OS === "windows";

/** "this Mac" or "this computer". */
export const HERE = MAC ? "this Mac" : "this computer";
/** "your Mac" or "your computer". */
export const YOURS = MAC ? "your Mac" : "your computer";
export const OS_NAME = MAC ? "macOS" : WINDOWS ? "Windows" : "Linux";
/** Where Bingsu's icon lives. */
export const TRAY = MAC ? "menu bar" : WINDOWS ? "taskbar" : "system tray";
/** The app that shows files. */
export const FILES = MAC ? "Finder" : WINDOWS ? "File Explorer" : "Files";
/** The app with the privacy switches. Linux has none Bingsu needs. */
export const SETTINGS_APP = MAC ? "System Settings" : "Settings";

/** A Mac keycap string as this computer writes it: "⇧⌘N" → "Ctrl+Shift+N". Leaves other text alone. */
export function keys(text: string) {
  if (MAC) return text;
  return text.replace(/([⌃⌥⇧⌘]+)([^\s⌃⌥⇧⌘)]+)/g, (_, mods: string, key: string) =>
    [/[⌘⌃]/.test(mods) && "Ctrl", mods.includes("⌥") && "Alt", mods.includes("⇧") && "Shift", key].filter(Boolean).join("+"));
}

export type Privacy = "Privacy_Microphone" | "Privacy_Accessibility" | "Privacy_Calendars" | "Notifications";

/** The settings page for one permission, or null where there's nothing to switch on. */
export function privacyUrl(p: Privacy): string | null {
  if (MAC) return p === "Notifications" ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension" : `x-apple.systempreferences:com.apple.preference.security?${p}`;
  if (WINDOWS) return p === "Privacy_Microphone" ? "ms-settings:privacy-microphone" : p === "Notifications" ? "ms-settings:notifications" : null;
  return null;
}
