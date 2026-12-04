// The agenda panel (P8.5): a month calendar, the chosen day's events, and an event card whose only
// action is Record meeting, a local recording of your mic and the call's sound. Bingsu never joins a call.
import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { emit } from "@tauri-apps/api/event";
import { ChevronLeft, ChevronRight, Mic, RefreshCw, Users, X } from "./icons";
import * as api from "./api";

const DAY = 24 * 3600 * 1000;
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export const peopleLabel = (people: api.Person[]) => {
  const first = (p: api.Person) => p.name.split(/\s+/)[0] || p.email;
  if (people.length <= 2) return people.map(first).join(", ");
  return `${first(people[0])}, ${first(people[1])} + ${people.length - 2}`;
};

function dayName(d: Date) {
  const today = new Date();
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, new Date(today.getTime() + DAY))) return "Tomorrow";
  if (sameDay(d, new Date(today.getTime() - DAY))) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export function Agenda({ active, onRecord, onOpen }: { active: boolean; onRecord: (e: api.CalEvent) => void; onOpen: (id: number) => void }) {
  const [cal, setCal] = useState<api.CalendarState | null>(null);
  const [events, setEvents] = useState<api.CalEvent[]>([]);
  const [updated, setUpdated] = useState(0);
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [day, setDay] = useState(() => new Date());
  const [open, setOpen] = useState<api.CalEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  // Without a calendar, the month shows your own recordings (P10.6).
  const [recorded, setRecorded] = useState<api.Meeting[]>([]);
  useEffect(() => { if (active) api.meetings(false).then(setRecorded).catch(() => {}); }, [active]);

  const load = useCallback(async (refresh = false) => {
    setError(null);
    try {
      const s = await api.calendarState();
      setCal(s);
      if (s.status === "authorized" && s.on) {
        const r = await api.calendarEvents(refresh);
        setEvents(r.events); setUpdated(r.updated);
      }
    } catch (e) { setError(api.message(e)); }
  }, []);
  useEffect(() => { load(); const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && open && !e.defaultPrevented && !document.querySelector(".scrim")) { e.preventDefault(); setOpen(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Monday-first, only the weeks this month needs; other months' days stay blank.
  const cells = useMemo(() => {
    const first = new Date(month);
    const lead = (first.getDay() + 6) % 7;
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - lead);
    return Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);
  const connected = cal?.status === "authorized" && cal.on;
  const busyDays = useMemo(() => new Set((connected ? events.map((e) => e.start) : recorded.map((m) => m.started_at)).map((t) => new Date(t).toDateString())), [connected, events, recorded]);
  const todays = events.filter((e) => sameDay(new Date(e.start), day));
  const recordedToday = recorded.filter((m) => sameDay(new Date(m.started_at), day));
  const next = events.find((e) => e.end > now && e.start >= now - 10 * 60_000);
  const mins = (m: api.Meeting) => (m.ended_at ? `${Math.max(1, Math.round((m.ended_at - m.started_at) / 60_000))} min` : "Recording");

  if (cal && cal.status === "unavailable") return null;

  return (
    <aside className="agenda" aria-label="Agenda">
      <div className="ag-head">
        <h3>Agenda</h3>
        <button className="btn" type="button" onClick={() => { const t = new Date(); setDay(t); setMonth(new Date(t.getFullYear(), t.getMonth(), 1)); }}>Today</button>
      </div>
      <>
          <div className="ag-nav">
            <span className="ag-month">{month.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
            <button className="ghost" type="button" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={15} /></button>
            <button className="ghost" type="button" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={15} /></button>
          </div>
          <div className="ag-cal" role="grid">
            {["M", "T", "W", "T", "F", "S", "S"].map((w, i) => <span key={i} className="wd">{w}</span>)}
            {cells.map((d) => d.getMonth() !== month.getMonth() ? <span key={d.toISOString()} aria-hidden /> : (
              <button key={d.toISOString()} type="button"
                aria-current={sameDay(d, new Date()) ? "date" : undefined} aria-pressed={sameDay(d, day)} aria-label={d.toDateString()} onClick={() => setDay(d)}>
                <b>{d.getDate()}</b>{busyDays.has(d.toDateString()) ? <i className="dot" /> : <i className="dot none" />}
              </button>
            ))}
          </div>
          <div className="ag-day"><h4>{dayName(day)}</h4></div>
          <div className="ag-events">
            {!connected && recordedToday.map((m) => (
              <button key={m.id} type="button" className="ag-ev past" onClick={() => onOpen(m.id)}>
                <time>{hhmm(m.started_at)}</time>
                <span className="ag-body"><span className="ag-t">{m.title}</span><span className="ag-p"><Mic className="i" aria-hidden />Recorded, {mins(m)}</span></span>
              </button>
            ))}
            {connected && todays.map((e) => {
              const soon = e.start - now;
              return (
                <button key={e.id} type="button" className={`ag-ev${e.end < now ? " past" : ""}${next?.id === e.id ? " next" : ""}`} aria-expanded={open?.id === e.id} onClick={() => setOpen(open?.id === e.id ? null : e)}>
                  <time>{hhmm(e.start)}</time>
                  <span className="ag-body">
                    <span className="ag-t">{e.title}</span>
                    {soon > 0 && soon <= 15 * 60_000 ? <span className="ag-soon">Starts in {Math.max(1, Math.round(soon / 60_000))} min</span>
                      : e.attendees.length ? <span className="ag-p"><Users className="i" aria-hidden />{peopleLabel(e.attendees)}</span> : null}
                  </span>
                </button>
              );
            })}
            {(connected ? !todays.length : !recordedToday.length) && <p className="ag-empty">{connected ? "No meetings" : "Nothing recorded"}</p>}
          </div>
          {!connected && (
            <div className="ag-connect">
              {cal?.status === "denied" || cal?.status === "restricted" ? (
                <>
                  <div><b>Calendar access is off</b><span>Allow it in System Settings.</span></div>
                  <button className="btn" type="button" onClick={() => openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")}>Open</button>
                </>
              ) : (
                <>
                  <div title="Recordings get their event's name and who was there. Bingsu only reads your calendar."><b>Add your calendar</b><span>Names your recordings</span></div>
                  {cal?.source === "link"
                    ? <button className="btn" type="button" onClick={() => emit("open-settings", "calendar")}>Add calendar link</button>
                    : <button className="btn" type="button" onClick={async () => { await api.calendarConnect().catch((e) => setError(api.message(e))); load(true); }}>Connect calendar</button>}
                </>
              )}
              {error && <span role="alert">{error}</span>}
            </div>
          )}
          {connected && <div className="ag-foot">
            <span className="hint">{cal?.selected.length ? `${cal.selected.length} calendar${cal.selected.length > 1 ? "s" : ""}` : "All calendars"}{updated ? `, updated ${hhmm(updated)}` : ""}</span>
            <button className="ghost" type="button" aria-label="Refresh" title="Refresh" onClick={() => load(true)}><RefreshCw size={14} /></button>
          </div>}
          {connected && error && <p className="ag-empty" role="alert">Couldn't read your calendar. <button className="btn" type="button" onClick={() => load(true)}>Try again</button></p>}
          {open && (
            <div className="ag-card" role="dialog" aria-label={open.title}>
              <div className="top">
                <div><h5>{open.title}</h5><div className="when">{hhmm(open.start)}–{hhmm(open.end)} · {open.calendar}</div></div>
                <button className="ghost" type="button" aria-label="Close" onClick={() => setOpen(null)}><X size={14} /></button>
              </div>
              {open.attendees.length > 0 && (
                <div className="people">
                  {open.attendees.slice(0, 3).map((p) => <div key={p.email}><span className="ini">{(p.name || p.email)[0]?.toUpperCase()}</span>{p.name || p.email}</div>)}
                  {open.attendees.length > 3 && <span className="hint">+ {open.attendees.length - 3} more</span>}
                </div>
              )}
              <div className="acts">
                {open.end > now ? (
                  <button className="btn primary" type="button" onClick={() => { setOpen(null); onRecord(open); }}><Mic className="i" aria-hidden />Record meeting</button>
                ) : <span className="hint">This meeting is over.</span>}
              </div>
            </div>
          )}
      </>
    </aside>
  );
}
