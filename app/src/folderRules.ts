// Folders (D36): the rules the UI shares with Rust (db.rs), kept pure so `npm test` checks them.

/** The icons a folder can have. None of them may stand for a page or feature elsewhere in Bingsu:
 *  tests/folders.test.ts fails if one does, and checks Rust allows exactly these (db.rs PICKER). */
export const PICKER = [
  "briefcase", "building-2", "handshake", "target", "rocket", "lightbulb", "megaphone", "chart-line",
  "scale", "gavel", "landmark", "graduation-cap", "book-open", "code", "palette", "pen-tool",
  "flask-conical", "globe", "plane", "coffee", "heart", "star", "flag", "bookmark",
] as const;

/** Suggested first in the Emoji tab (the first 24); every other emoji is in src/emojiData.ts. */
export const EMOJI = [
  "💼", "🚀", "🎯", "📈", "🤝", "💡", "📣", "🧠", "🧪", "🎨", "📚", "🎓", "🏛️", "⚖️", "🌍", "❤️",
  "⭐", "🔥", "🌱", "🍓", "☕", "🎵", "📷", "🎬", "🏃", "🧘", "🛒", "💰", "🧾", "📦", "🗂️", "👥",
  "🎉", "🏆", "🌊", "🌻", "🌈", "🐶", "🍀", "🧩", "🎮", "🦄", "🍕", "🎤", "🏔️", "🚲", "🛠️", "✈️",
];

/** Finder's tag colors (D38), the same list as db.rs COLORS. No color is the default. */
export const COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "grey"] as const;

const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
export const isEmoji = (icon: string | null | undefined) => !!icon && EMOJI_RE.test(icon);

/** The first emoji in some text, kept whole (👩‍💻, 🇮🇳, 👍🏽, ❤️), or null. */
export function firstEmoji(text: string): string | null {
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (EMOJI_RE.test(segment) && !/[\p{L}\p{N}\s]/u.test(segment.replace(/[\u20E3\uFE0F]/g, ""))) return segment;
  }
  return null;
}

/** The chip on a meeting: "Add to folder", "Acme", or "Acme + 1". */
export const chipLabel = (names: string[]) => (!names.length ? "Add to folder" : names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1}`);

export const MAX_NAME = 60;
/** The same rules Rust applies: no control or direction-override characters, trimmed, 1–60
 *  characters, and no other folder with the same name in any case. */
export function cleanName(raw: string, others: { id: number; name: string }[], self: number | null = null): { name: string } | { error: string } {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "").trim();
  if (!name) return { error: "Give the folder a name." };
  if ([...name].length > MAX_NAME) return { error: `Keep folder names to ${MAX_NAME} characters or fewer.` };
  const same = others.find((f) => f.id !== self && f.name.toLowerCase() === name.toLowerCase());
  if (same) return { error: `You already have a folder called ${same.name}.` };
  return { name };
}
