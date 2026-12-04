// Home (D35): your week in one sentence, three numbers, the streak calendar, where you dictate, and
// meetings. Everything comes from the activity tally (numbers only) and the meetings table.
import { useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { SETTINGS_APP, privacyUrl } from "./platform";
import * as api from "./api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Clock, Flame, Keyboard, Mic, Type, Users, X, Zap } from "./icons";
import { Mascot } from "./Mascot";
import { useSetting } from "./prefs";
import { duration, greeting, home, TYPING_WPM, WEEKS } from "./stats";

const fmt = (n: number) => n.toLocaleString();
const MONTH = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short" });
const DATE = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

function Stat({ icon: Icon, label, value, extra, note }: { icon: typeof Type; label: string; value: ReactNode; extra?: ReactNode; note: ReactNode }) {
  return (
    <section className="hm-card hm-stat" aria-label={label}>
      <div className="hm-lbl"><Icon className="i" aria-hidden />{label}</div>
      <div className="hm-val"><span className="hm-big tab-num">{value}</span>{extra}</div>
      <div className="hm-note">{note}</div>
    </section>
  );
}

/** A half-circle: your speed against typing's 40 wpm (the tick). */
function Gauge({ wpm }: { wpm: number }) {
  const max = Math.max(200, wpm);
  const at = (v: number, r = 26) => { const t = Math.PI * (1 - Math.min(v, max) / max); return [32 + r * Math.cos(t), 32 - r * Math.sin(t)]; };
  const [x, y] = at(wpm), [tx, ty] = at(TYPING_WPM), [tx2, ty2] = at(TYPING_WPM, 31);
  return (
    <svg className="hm-gauge" viewBox="0 0 64 36" aria-hidden>
      <path d="M6 32 A26 26 0 0 1 58 32" fill="none" stroke="var(--control)" strokeWidth="6" strokeLinecap="round" />
      <path d={`M6 32 A26 26 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`} fill="none" stroke="var(--heat-4)" strokeWidth="6" strokeLinecap="round" />
      <line x1={tx.toFixed(1)} y1={ty.toFixed(1)} x2={tx2.toFixed(1)} y2={ty2.toFixed(1)} stroke="var(--muted)" strokeWidth="1.5" />
    </svg>
  );
}

/** What the first run's Not now left off, until it's on or put away (D38). Checked every few seconds. */
function FinishSetup() {
  const [mic, setMic] = useState<string | null>(null);
  const [ax, setAx] = useState<boolean | null>(null);
  const [hidden, setHidden] = useSetting("finish_setup_hidden", false);
  useEffect(() => {
    const check = () => { api.micStatus().then(setMic).catch(() => {}); api.accessibilityStatus().then(setAx).catch(() => {}); };
    check();
    const t = setInterval(check, 3000);
    window.addEventListener("focus", check);
    return () => { clearInterval(t); window.removeEventListener("focus", check); };
  }, []);
  const micUrl = privacyUrl("Privacy_Microphone");
  const micOff = mic === "denied" || mic === "restricted";
  const rows = [
    mic !== null && mic !== "authorized" && (
      <div className="fs-row" key="mic"><span className="ico"><Mic className="i" aria-hidden /></span><span className="t"><b>Microphone</b>{micOff ? `Turned off before; only ${SETTINGS_APP} can turn it on.` : "Hears your voice while you hold your shortcut."}</span>
        {micOff ? <><span className="pstate">Off</span>{micUrl && <button className="btn" type="button" onClick={() => openUrl(micUrl)}>Open {SETTINGS_APP}</button>}</>
          : <button className="btn" type="button" onClick={() => { api.monitor("mic", () => {}).catch(() => {}); setTimeout(() => api.stopMonitor(), 1500); }}>Allow</button>}
      </div>
    ),
    ax === false && (
      <div className="fs-row" key="ax"><span className="ico"><Keyboard className="i" aria-hidden /></span><span className="t"><b>Accessibility</b>Types your words where your cursor is, in any app.</span>
        <span className="pstate">Off</span>
        <button className="btn" type="button" onClick={() => api.askAccessibility()}>Allow</button>
      </div>
    ),
  ].filter(Boolean);
  if (hidden || !rows.length) return null;
  return (
    <section className="hm-card hm-finish" aria-label="Finish setup">
      <div className="hm-head"><b>Finish setup</b><span>{rows.length} left</span><button className="ghost" type="button" aria-label="Hide" title="Hide" onClick={() => setHidden(true)}><X className="i" aria-hidden /></button></div>
      {rows}
    </section>
  );
}

export function HomePage({ active, onRecord }: { active: boolean; onRecord: () => void }) {
  const [name] = useSetting("name", "");
  const [stats, setStats] = useState<api.HomeStats | null>(null);
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => {
    if (!active) return;
    const load = () => api.homeStats(Date.now() - (WEEKS + 1) * 7 * 86_400_000).then(setStats).catch(() => {});
    load();
    api.hotkey().then((h) => setKeys(api.keycaps(h))).catch(() => {});
    // A new dictation shows at once.
    const un = listen("activity-changed", load);
    return () => { un.then((f) => f()); };
  }, [active]);
  if (!stats) return <div className="content hm" hidden={!active} />;

  const now = new Date();
  const h = home(stats, now);
  const sub = h.empty ? "Your numbers start with your first dictation."
    : h.weekWords ? <>You've dictated <b>{fmt(h.weekWords)} {h.weekWords === 1 ? "word" : "words"}</b> this week.</>
    : h.streak.current ? `Dictate today to keep your ${h.streak.current}-day streak.`
    : "Nothing dictated this week yet.";
  const max = Math.max(1, ...h.apps.map((a) => a.words));
  return (
    <div className="content hm" hidden={!active}>
      <div>
        <h2 className="title">{h.empty ? `Welcome to Bingsu${name ? `, ${name}` : ""}` : `${greeting(now)}${name ? `, ${name}` : ""}`}</h2>
        <p className="hm-sub">{sub}</p>
        {!h.empty && keys.length > 0 && <p className="hm-hint">Hold {keys.map((k) => <kbd key={k}>{k}</kbd>)} in any app to dictate.</p>}
      </div>
      <FinishSetup />
      {/* The three numbers only once there's something to count; before that, the tip leads. */}
      {!h.empty && (
        <div className="hm-stats">
          <Stat icon={Type} label="Words dictated" value={h.empty ? "–" : fmt(h.words)} note={h.empty ? "Nothing yet" : <><b>{fmt(h.weekWords)}</b> this week</>} />
          <Stat icon={Zap} label="Speaking speed" value={h.wpm ? <>{h.wpm}<small>wpm</small></> : "–"} extra={h.wpm ? <Gauge wpm={h.wpm} /> : null}
            note={h.wpm ? <><b>{(h.wpm / TYPING_WPM).toFixed(1)}×</b> faster than typing</> : "Nothing yet"} />
          <Stat icon={Clock} label="Time saved" value={h.empty ? "–" : duration(h.saved)} note={h.empty ? "Nothing yet" : `compared with typing at ${TYPING_WPM} wpm`} />
        </div>
      )}

      {h.empty ? (
        <section className="hm-card hm-tip">
          <Mascot mood="idle" />
          <div>
            <b>Hold {keys.map((k) => <kbd key={k}>{k}</kbd>)} in any app and talk</b>
            <span>Let go, and your words appear where you're typing. Or <button className="link" type="button" onClick={onRecord}>record a note</button>.</span>
          </div>
        </section>
      ) : (
        <div className="hm-row">
          <section className="hm-card hm-panel" aria-label="Streak">
            <div className="hm-head">
              <b><Flame className="i" aria-hidden />Streak</b>
              <span>{h.streak.current ? `${h.streak.current}-day streak, longest ${h.streak.longest}` : `No streak yet, longest ${h.streak.longest}`} {h.streak.longest === 1 ? "day" : "days"}</span>
            </div>
            {/* Right to left, so a narrow window loses the oldest weeks, never this week. */}
            <div className="hm-heat-wrap">
            <div className="hm-heat" role="img" aria-label={`${h.streak.current} days in a row; the longest was ${h.streak.longest}.`}>
              {h.heat.map((week, w) => {
                const first = week.find((d) => d && new Date(d.day).getDate() <= 7 && new Date(d.day).getDay() === 1);
                return first ? <span key={`m${w}`} className="m" style={{ gridColumn: `${w + 2} / span 4` }}>{MONTH(first.day)}</span> : null;
              })}
              {["Mon", "", "Wed", "", "Fri", "", ""].map((t, d) => <span key={`d${d}`} className="d" style={{ gridRow: d + 2 }}>{t}</span>)}
              {h.heat.flatMap((week, w) => week.map((d, i) => d && (
                <i key={d.day} className={`l${d.level}${d.today ? " today" : ""}`} style={{ gridColumn: w + 2, gridRow: i + 2 }} title={`${DATE(d.day)}: ${fmt(d.words)} ${d.words === 1 ? "word" : "words"}`} />
              )))}
            </div>
            </div>
            <div className="hm-legend" aria-hidden>Less<i className="l0" /><i className="l1" /><i className="l2" /><i className="l3" /><i className="l4" />More</div>
          </section>
          <section className="hm-card hm-panel" aria-label="Where you dictate">
            <div className="hm-head"><b><Mic className="i" aria-hidden />Where you dictate</b><span>words</span></div>
            {h.apps.length ? (
              <div className="hm-apps">
                {h.apps.map((a) => (
                  <div key={a.name} className="hm-app"><span title={a.name}>{a.name}</span><span className="bar"><i style={{ width: `${(a.words / max) * 100}%` }} /></span><em className="tab-num">{fmt(a.words)}</em></div>
                ))}
              </div>
            ) : <p className="hm-note hm-none">No dictations in the last 30 days.</p>}
            <p className="hm-note">From your shortcut, in the last 30 days</p>
          </section>
        </div>
      )}

      {h.meetings.count > 0 && (
        <section className="hm-card hm-meet" aria-label="Meetings">
          <div className="hm-head"><b><Users className="i" aria-hidden />Meetings</b></div>
          <div className="k tab-num">{fmt(h.meetings.count)}<small>{h.meetings.count === 1 ? "meeting" : "meetings"}</small></div>
          <div className="k tab-num">{duration(h.meetings.secs)}<small>recorded</small></div>
          <div className="k tab-num">{h.meetings.week}<small>this week</small></div>
          {h.meetings.you !== null && (
            <div className="split">
              <div className="keys"><span>Who talked</span><span><b>{h.meetings.you}%</b> you</span></div>
              <div className="bar" role="img" aria-label={`You talked ${h.meetings.you}% of the time.`}><i style={{ width: `${h.meetings.you}%` }} /><i /></div>
              <div className="keys"><span><i className="dot me" />You</span><span><i className="dot them" />Them</span></div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
