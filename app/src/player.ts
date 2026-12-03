// The meeting player's two tracks (P10.2): your mic and the call's sound, played as one.
type Track = { currentTime: number };

/** Seeks every track to the same moment, kept inside the recording. Returns that moment. */
export function seekAll(tracks: Track[], secs: number, duration: number) {
  const at = Math.max(0, Math.min(secs, duration || secs));
  tracks.forEach((t) => { t.currentTime = at; });
  return at;
}

/** Pulls the other tracks back to the first one when they drift more than 150 ms. */
export function follow(lead: Track, others: Track[]) {
  others.forEach((t) => { if (Math.abs(t.currentTime - lead.currentTime) > 0.15) t.currentTime = lead.currentTime; });
}
