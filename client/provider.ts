import type { Candidate } from "../shared/matching.ts";

export interface Provider {
  name: string;
  offsetMs?: number;
  search(text: string): Promise<Candidate[]>;
  lookup(track: { isrc?: string; title: string; artist: string }): Promise<Candidate[]>;
  playAt(id: string, positionAt: () => number): Promise<void>;
  seek(positionMs: number): Promise<void>;
  pause(): Promise<void>;
  position(id: string): Promise<number | null>;
}
