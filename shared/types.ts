export interface Track {
  isrc?: string;
  title: string;
  artist: string;
  durationMs: number;
  artworkUrl?: string;
}

export interface QueueItem {
  key: number;
  track: Track;
  by?: string;
  suggested?: boolean;
}

export interface RoomState {
  track: Track | null;
  by?: string;
  queue: QueueItem[];
  autoplay: boolean;
  playing: boolean;
  positionMs: number;
  updatedAt: number;
}

export type Service = "Spotify" | "Apple Music" | "Guest";

export interface Person {
  name: string;
  service: Service;
  you?: boolean;
}

export type ClientMessage =
  | { type: "ping"; sentAt: number }
  | { type: "add"; track: Track }
  | { type: "remove"; key: number }
  | { type: "skip" }
  | { type: "seek"; positionMs: number }
  | { type: "move"; key: number; by: -1 | 1 }
  | { type: "autoplay"; on: boolean }
  | { type: "hello"; service: Service; name: string }
  | { type: "play" }
  | { type: "pause" };

export type ServerMessage =
  | { type: "pong"; sentAt: number; serverTime: number }
  | { type: "state"; state: RoomState }
  | { type: "listeners"; people: Person[] };
