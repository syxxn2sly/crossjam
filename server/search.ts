import type { Track } from "../shared/types.ts";

const WINDOW_MS = 60_000;
const PER_WINDOW = 60;
const hits = new Map<string, { since: number; count: number }>();

export function allowed(who: string, now = Date.now()): boolean {
  if (hits.size > 5000) hits.clear();
  const seen = hits.get(who);
  if (!seen || now - seen.since > WINDOW_MS) {
    hits.set(who, { since: now, count: 1 });
    return true;
  }
  return ++seen.count <= PER_WINDOW;
}

export async function searchCatalog(term: string, token: string): Promise<Track[]> {
  const storefront = process.env.APPLE_STOREFRONT ?? "ca";
  const query = new URLSearchParams({ term, types: "songs", limit: "8" });
  const res = await fetch(`https://api.music.apple.com/v1/catalog/${storefront}/search?${query}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Apple search failed (${res.status})`);
  const data: any = await res.json();
  return (data.results.songs?.data ?? []).map(({ attributes: a }: any) => ({
    isrc: a.isrc,
    title: a.name,
    artist: a.artistName,
    durationMs: a.durationInMillis,
    artworkUrl: a.artwork?.url.replace("{w}", "600").replace("{h}", "600"),
  }));
}
