import { cleanTitle, lineAt, pickLyrics, type Lyrics } from "../shared/lyrics.ts";
import type { Track } from "../shared/types.ts";

async function search(title: string, artist: string) {
  const query = new URLSearchParams({ track_name: title, artist_name: artist });
  const res = await fetch(`https://lrclib.net/api/search?${query}`);
  if (!res.ok) throw new Error(`Lyrics lookup failed (${res.status}).`);
  return res.json();
}

async function find(track: Track): Promise<Lyrics> {
  const artist = track.artist.split(/,|&/)[0].trim();
  const found = pickLyrics(await search(track.title, artist), track.durationMs);
  const simpler = cleanTitle(track.title);
  if (found || simpler === track.title) return found;
  return pickLyrics(await search(simpler, artist), track.durationMs);
}

export function createLyricsCard(card: HTMLElement, lines: HTMLElement, hint: HTMLElement) {
  let track: Track | null = null;
  let positionMs = 0;
  let loadedFor = "";
  let lyrics: Lyrics = null;
  let shown = -2;

  const flipped = () => card.classList.contains("flipped");
  const paragraph = (text: string, className = "") => {
    const node = document.createElement("p");
    node.className = className;
    node.textContent = text;
    return node;
  };
  const message = (text: string) => lines.replaceChildren(paragraph(text));

  function draw() {
    if (!flipped() || !lyrics || !("synced" in lyrics)) return;
    const { synced } = lyrics;
    const current = lineAt(synced, positionMs);
    if (current === shown) return;
    shown = current;
    lines.replaceChildren(
      ...[-2, -1, 0, 1, 2].map((step) => {
        const line = synced[current + step];
        const text = line ? line.text || "\u266a" : "\u00a0";
        return paragraph(text, step === 0 ? "current" : "");
      }),
    );
  }

  async function load() {
    if (!flipped()) return;
    if (!track) return message("Pick a song to see its lyrics.");
    const key = `${track.title}|${track.artist}|${track.durationMs}`;
    if (key === loadedFor) return draw();
    loadedFor = key;
    lyrics = null;
    shown = -2;
    lines.scrollTop = 0;
    message("Looking for lyrics\u2026");
    try {
      const found = await find(track);
      if (loadedFor !== key) return;
      lyrics = found;
      lines.classList.toggle("plain", !!found && "plain" in found);
      if (!found) return message("No lyrics for this song.");
      if ("plain" in found) return lines.replaceChildren(...found.plain.map((text) => paragraph(text || "\u00a0")));
      draw();
    } catch {
      if (loadedFor !== key) return;
      loadedFor = "";
      message("Couldn't load lyrics. Flip back and try again.");
    }
  }

  function flip() {
    const on = card.classList.toggle("flipped");
    card.setAttribute("aria-pressed", String(on));
    card.setAttribute("aria-label", on ? "Show record" : "Show lyrics");
    hint.textContent = on ? "tap to flip back" : "tap the record for lyrics";
    void load();
  }

  card.onclick = flip;
  card.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    flip();
  };

  return {
    setTrack(next: Track | null) {
      track = next;
      void load();
    },
    setPosition(ms: number) {
      positionMs = ms;
      draw();
    },
  };
}
