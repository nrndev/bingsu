// settings.json, shared with Rust (which reads speech_model, voice_model and profile from it).
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getStore, type Store } from "@tauri-apps/plugin-store";
import { useCallback, useEffect, useState } from "react";
import * as api from "./api";

// Rust opens settings.json at startup; the UI may only use that one store. `load` isn't allowed:
// it takes any path and would let a compromised page write JSON anywhere (SECURITY.md S3).
let store: Promise<Store> | null = null;
export const settings = () => (store ??= getStore("settings.json")
  .then((s) => s ?? Promise.reject(new Error("settings.json isn't open")))
  .catch((e) => { store = null; throw e; })); // the next call tries again

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  return ((await (await settings()).get<T>(key)) ?? fallback) as T;
}
export async function setSetting(key: string, value: unknown) {
  await (await settings()).set(key, value);
}

/** One setting as React state, saved on every change, and kept in step with the other windows. */
export function useSetting<T>(key: string, fallback: T): [T, (v: T) => void, boolean] {
  const [value, setValue] = useState<T>(fallback);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    getSetting(key, fallback).then((v) => { setValue(v); setReady(true); });
    const un = settings().then((s) => s.onKeyChange<T>(key, (v) => setValue(v ?? fallback)));
    return () => { un.then((f) => f()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const update = useCallback((v: T) => { setValue(v); setSetting(key, v); }, [key]);
  return [value, update, ready];
}

/** The catalog, what's installed, and live download progress (the "download" event). */
export function useModels() {
  const [state, setState] = useState<api.ModelsState | null>(null);
  const [progress, setProgress] = useState<Record<string, api.Progress>>({});
  const refresh = useCallback(() => api.modelsState().then((s) => {
    setState(s);
    setProgress((p) => ({ ...Object.fromEntries(s.downloads.map((d) => [d.id, d])), ...p }));
  }), []);
  useEffect(() => {
    refresh();
    const un = api.onDownload((p) => {
      setProgress((all) => ({ ...all, [p.id]: p }));
      if (p.state === "done" || p.state === "cancelled") refresh();
    });
    return () => { un.then((f) => f()); };
  }, [refresh]);
  const isInstalled = useCallback((id: string) => !!state?.installed.some((m) => m.id === id), [state]);
  const entry = useCallback((id: string) => state?.catalog.models.find((m) => m.id === id), [state]);
  return { state, progress, refresh, isInstalled, entry };
}

/** Appearance (P10.5): Auto follows the Mac; Light or Dark pins this window, its title bar included. */
export async function followTheme() {
  const s = await settings();
  const apply = (t: unknown) => {
    const theme = t === "light" || t === "dark" ? t : "system";
    document.documentElement.dataset.theme = theme;
    getCurrentWindow().setTheme(theme === "system" ? null : theme).catch(() => {});
  };
  apply(await s.get("theme"));
  await s.onKeyChange("theme", apply);
}

export const ACTIVE = new Set(["queued", "downloading", "verifying", "unpacking"]);
