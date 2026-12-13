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

export function needsSeek(actualMs: number, expectedMs: number, limitMs = DRIFT_LIMIT_MS): boolean {
  return Math.abs(actualMs - expectedMs) > limitMs;
}

const TIGHT_LIMIT_MS = 250;
const TIGHT_TRIES = 3;
const MAX_LEAD_MS = 1500;

export function correction(actualMs: number, expectedMs: number, leadMs: number, tries: number): number | null {
  if (!needsSeek(actualMs, expectedMs, tries < TIGHT_TRIES ? TIGHT_LIMIT_MS : DRIFT_LIMIT_MS)) return null;
  const next = leadMs - (actualMs - expectedMs) * 0.8;
  return Math.max(-MAX_LEAD_MS, Math.min(MAX_LEAD_MS, Math.round(next)));
}
