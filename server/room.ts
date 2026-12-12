import { expectedPosition, START_DELAY_MS } from "../shared/sync.ts";
import type { ClientMessage, RoomState, Track } from "../shared/types.ts";

export const emptyRoom = (): RoomState => ({
  track: null,
  queue: [],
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
  return { track: next?.track ?? null, queue, playing, positionMs: 0, updatedAt: playing ? now + NEXT_DELAY_MS : now };
}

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

export function applyCommand(state: RoomState, msg: ClientMessage, now: number): RoomState | null {
  switch (msg.type) {
    case "add": {
      if (!isTrack(msg.track)) return null;
      const { isrc, title, artist, durationMs } = msg.track;
      const track = { isrc, title, artist, durationMs, artworkUrl: safeArtwork(msg.track.artworkUrl) };
      if (!state.track) return { ...state, track, playing: false, positionMs: 0, updatedAt: now };
      if (state.queue.length >= MAX_QUEUE) return null;
      return { ...state, queue: [...state.queue, { key: ++lastKey, track }] };
    }
    case "remove": {
      const queue = state.queue.filter((item) => item.key !== msg.key);
      return queue.length === state.queue.length ? null : { ...state, queue };
    }
    case "skip": {
      return state.track ? advance(state, now) : null;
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
