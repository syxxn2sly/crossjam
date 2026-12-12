import type { Track } from "./types.ts";

export interface Candidate extends Track {
  id: string;
}

const VERSION_WORDS = ["live", "remix", "acoustic", "instrumental", "karaoke", "sped up", "slowed", "demo"];

export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[([](feat|ft|featuring|with)\b[^)\]]*[)\]]/g, "")
    .replace(/\b(feat|ft|featuring)\b.*$/g, "")
    .replace(/-\s*(\d{4}\s*)?remaster(ed)?(\s*\d{4})?/g, "")
    .replace(/[([](\d{4}\s*)?remaster(ed)?(\s*\d{4})?[)\]]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const versionTags = (title: string) =>
  VERSION_WORDS.filter((w) => new RegExp(`\\b${w}\\b`).test(title.toLowerCase())).join(",");

const firstArtist = (artist: string) => normalize(artist.split(/,|&| x /i)[0] ?? "");

export function pickMatch(target: Track, candidates: Candidate[]): Candidate | null {
  const closestLength = (list: Candidate[]) =>
    [...list].sort(
      (a, b) => Math.abs(a.durationMs - target.durationMs) - Math.abs(b.durationMs - target.durationMs),
    )[0] ?? null;

  if (target.isrc) {
    const exact = candidates.filter((c) => c.isrc?.toUpperCase() === target.isrc!.toUpperCase());
    if (exact.length) return closestLength(exact);
  }

  return closestLength(
    candidates.filter((c) => {
      const artistA = firstArtist(target.artist);
      const artistB = firstArtist(c.artist);
      return (
        normalize(c.title) === normalize(target.title) &&
        versionTags(c.title) === versionTags(target.title) &&
        artistA !== "" &&
        artistB !== "" &&
        artistA === artistB &&
        Math.abs(c.durationMs - target.durationMs) <= 3000
      );
    }),
  );
}
