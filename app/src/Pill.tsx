// The floating pill (P4.7): your level and the time while you dictate in another app. It never
// takes focus, so the text lands at your cursor.
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Mascot, type Mood } from "./Mascot";

type PillState = { state: "listening" | "writing" | "done" | "faint" | "error" | "hidden"; level: number; secs: number; text: string | null };
const MOOD: Record<PillState["state"], Mood> = { listening: "listening", writing: "thinking", done: "happy", faint: "worried", error: "worried", hidden: "idle" };

export function Pill() {
  const [p, setP] = useState<PillState>({ state: "listening", level: 0, secs: 0, text: null });
  const [bars, setBars] = useState([0, 0, 0, 0, 0]);
  useEffect(() => {
    document.documentElement.classList.add("pill-window");
    const un = listen<PillState>("pill", (e) => {
      setP(e.payload);
      const l = e.payload.level;
      setBars([0.55, 0.8, 1, 0.8, 0.55].map((k) => Math.min(1, l * k * 1.3 * (0.85 + Math.random() * 0.3))));
    });
    return () => { un.then((f) => f()); };
  }, []);
  const time = `${Math.floor(p.secs / 60)}:${String(Math.floor(p.secs % 60)).padStart(2, "0")}`;
  const msg = p.state === "writing" ? "Writing…" : p.text ?? (p.state === "done" ? "Done" : "");
  // Errors say the problem, then the fix on its own line (review #38); the window grows to fit.
  const says = p.state === "faint" || p.state === "error";
  // The first sentence is the headline, and headlines take no full stop (D41); the rest says the fix.
  const [first, ...rest] = msg.split(/(?<=[.!?])\s+/);
  const head = first.replace(/\.$/, "");
  return (
    <div className={`pill${says ? " says" : ""}`} role="status" aria-live="polite">
      <Mascot mood={MOOD[p.state]} />
      {p.state === "listening" ? (
        <>
          <span className="bars" aria-hidden="true">{bars.map((h, i) => <i key={i} style={{ ["--h" as string]: h }} />)}</span>
          <span className="tab-num">{time}</span>
        </>
      ) : (
        <span className="msg">{says ? <><b>{head}</b>{rest.length > 0 && <span>{rest.join(" ")}</span>}</> : msg}</span>
      )}
    </div>
  );
}
