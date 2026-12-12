import type { RoomState } from "./types.ts";

export const DRIFT_LIMIT_MS = 1500;
export const START_DELAY_MS = 3000;
export const SEEK_DELAY_MS = 800;

export function clockOffset(sentAt: number, serverTime: number, receivedAt: number): number {
  return serverTime - (sentAt + receivedAt) / 2;
}

export function expectedPosition(state: RoomState, now: number): number {
  if (!state.playing) return state.positionMs;
  return state.positionMs + Math.max(0, now - state.updatedAt);
}

export function needsSeek(actualMs: number, expectedMs: number): boolean {
  return Math.abs(actualMs - expectedMs) > DRIFT_LIMIT_MS;
}
