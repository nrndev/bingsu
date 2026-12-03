// The title bar's right end (D34): Record and ⋯ for the page you're on. Pages draw their Record
// controls there through a portal, so each keeps its own state, and lend ⋯ their actions.
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";

/** Where Record goes: the title bar's slot, once it's on screen. */
export const RecordSlot = createContext<HTMLElement | null>(null);
export function InTitleBar({ children }: { children: ReactNode }) {
  const el = useContext(RecordSlot);
  return el ? createPortal(children, el) : null;
}

/** A menu row: an action, a ticked choice (`checked`), a submenu (`items`), or "-" for a line. */
export type MenuItem = { text: string; run?: () => void; enabled?: boolean; checked?: boolean; items?: MenuItem[] } | "-";
declare global {
  interface Window { __bingsuMenu?: (items: MenuItem[], at: { x: number; y: number }) => void }
}

/** The page on screen lends ⋯ its actions; they're read when the menu opens, so always current. */
export const PageMenu = createContext<{ current: (() => MenuItem[]) | null }>({ current: null });
export function usePageMenu(active: boolean, items: () => MenuItem[]) {
  const reg = useContext(PageMenu);
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    if (!active) return;
    const f = () => latest.current();
    reg.current = f;
    return () => { if (reg.current === f) reg.current = null; };
  }, [active, reg]);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const native = (i: MenuItem): any => {
  if (i === "-") return { item: "Separator" };
  const base = { text: i.text, enabled: i.enabled ?? true };
  if (i.items) return { ...base, items: i.items.map(native) };
  if (i.checked !== undefined) return { ...base, checked: i.checked, action: i.run };
  return { ...base, action: i.run };
};

/** A real macOS menu at `at`. The browser preview draws a stand-in instead (devMock.ts). */
export async function popup(items: MenuItem[], at: { x: number; y: number }) {
  if (window.__bingsuMenu) return window.__bingsuMenu(items, at);
  const menu = await Menu.new({ items: items.map(native) });
  // ponytail: each menu stays in Tauri's resource table (a few bytes); close() it if menus ever get heavy.
  await menu.popup(new LogicalPosition(at.x, at.y));
}
