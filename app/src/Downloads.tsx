// The download strip (P2.4): name, percent and size, with Pause, Resume and Cancel.
import * as api from "./api";
import { ACTIVE } from "./prefs";

export function DownloadRow({ p, name }: { p: api.Progress; name: string }) {
  const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
  const label =
    p.state === "error" ? <span className="err">{p.error}</span>
    : p.state === "verifying" ? "Checking the download…"
    : p.state === "unpacking" ? "Unpacking…"
    : p.state === "queued" ? "Waiting for the previous download"
    : p.state === "paused" ? `Paused at ${pct}%, ${api.mb(p.done)} of ${api.mb(p.total)}`
    : `${pct}%, ${api.mb(p.done)} of ${api.mb(p.total)}`;
  return (
    <div className="dl-row" role="status">
      <span><b>{name}</b> <span className="tab-num">{label}</span></span>
      {p.state === "paused" || p.state === "error" ? (
        <button className="btn" type="button" onClick={() => api.downloadModel(p.id)}>{p.state === "error" ? "Try again" : "Resume"}</button>
      ) : (
        <button className="btn" type="button" onClick={() => api.pauseDownload(p.id)} disabled={p.state !== "downloading"}>Pause</button>
      )}
      <button className="btn" type="button" onClick={() => api.cancelDownload(p.id)}>Cancel</button>
      <div className="dl-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function DownloadStrip({ progress, name }: { progress: Record<string, api.Progress>; name: (id: string) => string }) {
  const rows = Object.values(progress).filter((p) => ACTIVE.has(p.state) || p.state === "paused" || p.state === "error");
  if (!rows.length) return null;
  return <div className="dl">{rows.map((p) => <DownloadRow key={p.id} p={p} name={name(p.id)} />)}</div>;
}
