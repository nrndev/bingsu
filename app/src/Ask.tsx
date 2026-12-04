// Ask across meetings (P7.5): every claim cited. A citation pill opens the retrieved excerpt (never
// generated text) and can jump to that moment in the meeting. Phase 9: your chosen AI answers.
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowUp, Cloud, Lock, Square } from "./icons";
import * as api from "./api";
import { Markdown } from "./Markdown";
import { Mascot } from "./Mascot";
import { HERE } from "./platform";

export function AskPage({ active, onOpen, onChooseAi }: { active: boolean; onOpen: (id: number, ms: number) => void; onChooseAi: () => void }) {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const [answer, setAnswer] = useState("");
  const [sources, setSources] = useState<api.Excerpt[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<api.Excerpt | null>(null);
  const [ai, setAi] = useState<api.AiState | null>(null);
  useEffect(() => { if (active) api.aiState().then(setAi).catch(() => {}); }, [active]);
  // Leaving the page stops the answer (P9.3).
  useEffect(() => { if (!active) api.stopAsk().catch(() => {}); }, [active]);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (active) field.current?.focus(); }, [active]);
  const cur = api.currentAi(ai);
  useEffect(() => {
    const u1 = listen<{ excerpts: api.Excerpt[] }>("ask-sources", (e) => setSources(e.payload.excerpts));
    const u2 = listen<string>("ask-token", (e) => setAnswer((a) => a + e.payload));
    return () => { [u1, u2].forEach((u) => u.then((f) => f())); };
  }, []);
  const submit = async () => {
    const question = q.trim();
    if (!question || busy) return;
    setAsked(question); setAnswer(""); setSources([]); setError(null); setOpen(null); setBusy(true);
    try { await api.ask(question); } catch (e) { setError(api.message(e)); }
    setBusy(false);
  };
  const cite = (n: number) => {
    const ex = sources.find((s) => s.n === n);
    return ex ? <button type="button" className="cite" onClick={() => setOpen(ex)} title={`${ex.title} · ${api.clock(ex.start_ms)}`}>{n}</button> : <span>[{n}]</span>;
  };
  return (
    <div className="content" hidden={!active}>
      <h2 className="title">Ask</h2>
      <p className="page-sub">Ask anything about your meetings. Answers link to what was said.</p>
      {ai && !cur && (
        <div className="alert">
          <Mascot mood="thinking" />
          <div><b>No AI chosen</b><span>Pick an AI to answer questions. Bingsu's own model works offline.</span></div>
          <div className="acts"><button className="btn primary" type="button" onClick={onChooseAi}>Choose an AI</button></div>
        </div>
      )}
      <div className="ask-box">
        <input ref={field} value={q} placeholder="What did we decide about the launch?" aria-label="Your question" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
        {busy
          ? <button className="btn" type="button" onClick={() => api.stopAsk()} aria-label="Stop"><Square size={13} aria-hidden /></button>
          : <button className="btn primary" type="button" onClick={submit} disabled={!q.trim() || !cur} aria-label="Ask"><ArrowUp size={15} aria-hidden /></button>}
      </div>
      {cur && (
        <p className="hint">
          <button className="aichip" type="button" onClick={onChooseAi} title="Change in Settings → AI">{cur.company ? <Cloud aria-hidden /> : <Lock aria-hidden />}{cur.name}</button>
          {cur.company ? ` Ask sends your question and the matching excerpts to ${cur.company}.` : ` Answers on ${HERE}.`}
        </p>
      )}
      {!asked && cur && (
        <div className="notes-empty">
          <Mascot mood="idle" />
          <b>Ask about your meetings</b>
          <span>A decision, a name, a number. Every answer links to what was said.</span>
        </div>
      )}
      {asked && (
        <div className="panel qa">
          <p className="asked">{asked}</p>
          {busy && !answer && <div className="vc-row"><Mascot mood="thinking" /><span className="hint" role="status">{sources.length ? `Found ${sources.length} ${sources.length === 1 ? "excerpt" : "excerpts"} on ${HERE}. ${cur?.name ?? "Your AI"} is answering…` : "Looking through your meetings…"}</span></div>}
          {/* Read out once it's finished, not word by word while it streams. */}
          <div aria-live="polite" aria-busy={busy}>{answer && <Markdown text={answer} cite={cite} />}</div>
          {error && <div className="notice" role="alert"><span>{error}</span></div>}
          {open && (
            <div className="excerpt" role="dialog" aria-label={`Excerpt ${open.n}`}>
              <div className="bar"><b>[{open.n}] {open.title}</b><span className="hint">{new Date(open.started_at).toLocaleDateString()} · {api.clock(open.start_ms)}</span>
                <div className="end"><button className="btn" type="button" onClick={() => onOpen(open.meeting_id, open.start_ms)}>Open the meeting here</button><button className="btn outline" type="button" onClick={() => setOpen(null)}>Close</button></div>
              </div>
              <p className="excerpt-text">{open.text}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
