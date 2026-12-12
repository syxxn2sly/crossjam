export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface LyricsEntry {
  duration: number;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export type Lyrics = { synced: LyricLine[] } | { plain: string[] } | null;

const STAMP = /\[(\d{1,3}):(\d{2}(?:\.\d{1,3})?)\]/g;
const CLOSE_ENOUGH_S = 4;

export function parseSynced(source: string): LyricLine[] {
  return source
    .split("\n")
    .flatMap((row) => {
      const text = row.replace(STAMP, "").trim();
      return Array.from(row.matchAll(STAMP), (m) => ({ timeMs: Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text }));
    })
    .sort((a, b) => a.timeMs - b.timeMs);
}

export function lineAt(lines: LyricLine[], positionMs: number): number {
  let index = -1;
  while (index + 1 < lines.length && lines[index + 1].timeMs <= positionMs) index++;
  return index;
}

export const cleanTitle = (title: string) =>
  title.replace(/\s*[([].*?[)\]]/g, "").replace(/\s+-\s+.*$/, "").trim() || title;

export function pickLyrics(entries: LyricsEntry[], durationMs: number): Lyrics {
  const off = (e: LyricsEntry) => Math.abs(e.duration - durationMs / 1000);
  const ranked = [...entries].sort((a, b) => off(a) - off(b));
  const timed = ranked.find((e) => e.syncedLyrics && off(e) <= CLOSE_ENOUGH_S);
  if (timed) return { synced: parseSynced(timed.syncedLyrics!) };
  const words = ranked.find((e) => e.plainLyrics);
  return words ? { plain: words.plainLyrics!.split("\n") } : null;
}
