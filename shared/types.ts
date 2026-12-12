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
}

export interface RoomState {
  track: Track | null;
  queue: QueueItem[];
  playing: boolean;
  positionMs: number;
  updatedAt: number;
}

export type ClientMessage =
  | { type: "ping"; sentAt: number }
  | { type: "add"; track: Track }
  | { type: "remove"; key: number }
  | { type: "skip" }
  | { type: "play" }
  | { type: "pause" };

export type ServerMessage =
  | { type: "pong"; sentAt: number; serverTime: number }
  | { type: "state"; state: RoomState };
