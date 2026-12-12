import { normalize } from "../shared/matching.ts";
import type { Track } from "../shared/types.ts";

export const songKey = (track: Track) => `${normalize(track.title)}|${normalize(track.artist.split(/,|&/)[0] ?? "")}`;

const shuffle = <T>(list: T[]) =>
  list.map((item) => [Math.random(), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

export async function recommend(seed: Track, seen: Set<string>, token: string): Promise<Track | null> {
  const base = `https://api.music.apple.com/v1/catalog/${process.env.APPLE_STOREFRONT ?? "ca"}`;
  const get = async (path: string): Promise<any> => {
    const res = await fetch(base + path, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Apple Music recommendations failed (${res.status})`);
    return res.json();
  };

  let song = seed.isrc ? (await get(`/songs?filter[isrc]=${encodeURIComponent(seed.isrc)}&include=artists`)).data[0] : undefined;
  if (!song) {
    const term = encodeURIComponent(`${seed.title} ${seed.artist.split(",")[0]}`);
    const found = (await get(`/search?term=${term}&types=songs&limit=1`)).results.songs?.data[0];
    if (found) song = (await get(`/songs/${found.id}?include=artists`)).data[0];
  }
  const artistId = song?.relationships?.artists?.data[0]?.id;
  if (!artistId) return null;

  const artist = async (id: string) => (await get(`/artists/${id}?views=top-songs,similar-artists`)).data[0];
  const main = await artist(artistId);
  const similar = shuffle<any>(main.views?.["similar-artists"]?.data ?? []).slice(0, 3);
  const others = await Promise.all(similar.map((item) => artist(item.id)));

  const fresh = (artists: any[]): Track[] =>
    artists
      .flatMap((entry) => (entry.views?.["top-songs"]?.data ?? []).slice(0, 8))
      .map(({ attributes: a }: any) => ({
        isrc: a.isrc,
        title: a.name,
        artist: a.artistName,
        durationMs: a.durationInMillis,
        artworkUrl: a.artwork?.url.replace("{w}", "600").replace("{h}", "600"),
      }))
      .filter((track: Track) => track.durationMs > 0 && !seen.has(songKey(track)));

  const fromSimilar = fresh(others);
  const pool = fromSimilar.length && Math.random() < 0.7 ? fromSimilar : fresh([main]);
  return shuffle(pool.length ? pool : fromSimilar)[0] ?? null;
}
