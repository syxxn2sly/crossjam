import { expectedPosition, SEEK_DELAY_MS, START_DELAY_MS } from "../shared/sync.ts";
import type { ClientMessage, RoomState, Track } from "../shared/types.ts";

export const emptyRoom = (): RoomState => ({
  track: null,
  queue: [],
  autoplay: true,
  playing: false,
  positionMs: 0,
  updatedAt: 0,
});

const MAX_QUEUE = 50;
const NEXT_DELAY_MS = 2000;
let lastKey = 0;

export function advance(state: RoomState, now: number): RoomState {
  const [next, ...queue] = state.queue;
  const playing = !!next && state.playing;
  return { ...state, track: next?.track ?? null, by: next?.by, queue, playing, positionMs: 0, updatedAt: playing ? now + NEXT_DELAY_MS : now };
}

export const needsSuggestion = (state: RoomState) =>
  state.autoplay && state.playing && !!state.track && state.queue.length === 0;

export function suggest(state: RoomState, track: Track): RoomState {
  return { ...state, queue: [{ key: ++lastKey, track, suggested: true, by: "Autoplay" }] };
}

export const cleanName = (name: unknown) =>
  (typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 20) : "") || "Someone";

function safeArtwork(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length > 600 || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  const trusted = hostname === "i.scdn.co" || hostname.endsWith(".mzstatic.com");
  return protocol === "https:" && trusted ? url : undefined;
}

function isTrack(t: any): t is Track {
  return (
    !!t &&
    typeof t.title === "string" && t.title.length <= 300 &&
    typeof t.artist === "string" && t.artist.length <= 300 &&
    Number.isFinite(t.durationMs) && t.durationMs > 0 &&
    (t.isrc === undefined || (typeof t.isrc === "string" && /^[A-Za-z0-9]{12}$/.test(t.isrc)))
  );
}

export function applyCommand(state: RoomState, msg: ClientMessage, now: number, by?: string): RoomState | null {
  switch (msg.type) {
    case "add": {
      if (!isTrack(msg.track)) return null;
      const { isrc, title, artist, durationMs } = msg.track;
      const track = { isrc, title, artist, durationMs, artworkUrl: safeArtwork(msg.track.artworkUrl) };
      if (!state.track) return { ...state, track, by, playing: false, positionMs: 0, updatedAt: now };
      if (state.queue.length >= MAX_QUEUE) return null;
      const firstSuggested = state.queue.findIndex((item) => item.suggested);
      const queue = [...state.queue];
      queue.splice(firstSuggested === -1 ? queue.length : firstSuggested, 0, { key: ++lastKey, track, by });
      return { ...state, queue };
    }
    case "remove": {
      const queue = state.queue.filter((item) => item.key !== msg.key);
      return queue.length === state.queue.length ? null : { ...state, queue };
    }
    case "move": {
      const from = state.queue.findIndex((item) => item.key === msg.key);
      const to = from + (msg.by === -1 ? -1 : 1);
      if (from === -1 || to < 0 || to >= state.queue.length) return null;
      const queue = [...state.queue];
      [queue[from], queue[to]] = [{ ...queue[to], suggested: false }, { ...queue[from], suggested: false }];
      return { ...state, queue };
    }
    case "autoplay": {
      const autoplay = msg.on === true;
      const queue = autoplay ? state.queue : state.queue.filter((item) => !item.suggested);
      return { ...state, autoplay, queue };
    }
    case "skip": {
      return state.track ? advance(state, now) : null;
    }
    case "seek": {
      if (!state.track || !Number.isFinite(msg.positionMs)) return null;
      const positionMs = Math.max(0, Math.min(msg.positionMs, state.track.durationMs - 1000));
      return { ...state, positionMs, updatedAt: state.playing ? now + SEEK_DELAY_MS : now };
    }
    case "play": {
      if (!state.track || state.playing) return null;
      return { ...state, playing: true, updatedAt: now + START_DELAY_MS };
    }
    case "pause": {
      if (!state.playing) return null;
      const positionMs = Math.min(expectedPosition(state, now), state.track!.durationMs);
      return { ...state, playing: false, positionMs, updatedAt: now };
    }
    default:
      return null;
  }
}
