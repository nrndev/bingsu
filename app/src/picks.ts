// The first run's model picks for every language you speak (P10.7). The catalog has picks per
// language and "*" for multilingual; a pick only counts if it hears all of your languages.
type Model = { id: string; role: string; languages: string[] };
type Picks = { recommended: string; faster: string; accurate: string };
type Catalog = { models: Model[]; picks: Record<string, Picks> };

export const KINDS = ["recommended", "faster", "accurate"] as const;

export function pickFor(cat: Catalog, langs: string[]): Picks {
  const byId = new Map(cat.models.map((m) => [m.id, m]));
  const hearsAll = (id?: string) => !!id && langs.every((l) => byId.get(id)?.languages.includes(l));
  const out = {} as Picks;
  for (const kind of KINDS) {
    // Your languages' own picks first, in your order, then the multilingual one.
    const tries = [...langs.map((l) => cat.picks[l]?.[kind]), cat.picks["*"]?.[kind]];
    out[kind] = tries.find(hearsAll) ?? cat.picks["*"][kind];
  }
  return out;
}
