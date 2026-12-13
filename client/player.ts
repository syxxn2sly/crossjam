import { pickMatch } from "../shared/matching.ts";
import { correction, expectedPosition } from "../shared/sync.ts";
import type { RoomState, Track } from "../shared/types.ts";
import type { Provider } from "./provider.ts";

const CHECK_EVERY_MS = 3000;
const RECHECK_MS = 1500;
const MISSES_BEFORE_RESTART = 2;
const MAX_RESTARTS = 3;
const END_MARGIN_MS = 5000;

export function createFollower(
  provider: Provider,
  serverNow: () => number,
  report: (status: string) => void,
  stuck: (dropped: boolean) => void = () => {},
  nudge: () => number = () => 0,
) {
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let matched: { key: string; id: string | null } | null = null;

  let lastPlayback = "";
  let hadTrack = false;
  let leadMs = 0;
  let misses = 0;
  let restarts = 0;
  let latest: RoomState | null = null;
  let live: string | null = null;

  async function idFor(track: Track): Promise<string | null> {
    const key = JSON.stringify(track);
    if (matched?.key !== key) {
      matched = { key, id: pickMatch(track, await provider.lookup(track))?.id ?? null };
    }
    return matched.id;
  }

  async function run(state: RoomState, mine: number) {
    if (mine !== version) return;
    if (!state.track) {
      if (hadTrack) await provider.pause();
      hadTrack = false;
      return report("Pick a song to start.");
    }
    hadTrack = true;
    if (!state.playing) await provider.pause();
    const id = await idFor(state.track);
    if (mine !== version) return;
    if (!id) return report(`Couldn't find this song on ${provider.name}.`);
    if (!state.playing) return report(`Ready on ${provider.name}.`);

    const wait = state.updatedAt - serverNow();
    if (wait > 0) {
      report("Starting…");
      await new Promise((r) => setTimeout(r, wait));
      if (mine !== version) return;
    }
    const position = expectedPosition(state, serverNow());
    if (position >= state.track.durationMs) return report("Song finished.");
    try {
      await provider.playAt(id, () => target(state));
      report("Playing in sync.");
    } finally {
      if (mine === version) live = id;
      scheduleCheck(state, id, mine, 0, RECHECK_MS);
    }
  }

  const wanted = (state: RoomState) => expectedPosition(state, serverNow()) + (provider.offsetMs ?? 0) + nudge();
  const target = (state: RoomState) => Math.max(0, wanted(state) + leadMs);

  async function check(state: RoomState, id: string, mine: number, tries: number): Promise<number> {
    const actual = await provider.position(id);
    const expected = expectedPosition(state, serverNow());
    if (mine !== version) return tries;
    if (actual !== null) {
      misses = 0;
      restarts = 0;
      stuck(false);
      const lead = correction(actual, wanted(state), leadMs, tries);
      if (lead === null) return tries;
      leadMs = lead;
      await provider.seek(target(state));
      return tries + 1;
    }
    if (++misses < MISSES_BEFORE_RESTART || expected > state.track!.durationMs - END_MARGIN_MS) return tries;
    misses = 0;
    if (restarts >= MAX_RESTARTS) {
      stuck(true);
      report("Your music stopped. Tap Rejoin.");
      return tries;
    }
    restarts++;
    await provider.playAt(id, () => target(state));
    report("Playing in sync.");
    return tries;
  }

  function scheduleCheck(state: RoomState, id: string, mine: number, tries: number, delay: number) {
    timer = setTimeout(() => {
      enqueue(async () => {
        if (mine !== version || expectedPosition(state, serverNow()) >= state.track!.durationMs) return;
        let next = tries;
        try {
          next = await check(state, id, mine, tries);
        } catch (err) {
          stuck(true);
          report(err instanceof Error ? err.message : String(err));
        }
        if (mine === version) scheduleCheck(state, id, mine, next, next > tries ? RECHECK_MS : CHECK_EVERY_MS);
      });
    }, delay);
  }

  function enqueue(task: () => Promise<void>) {
    queue = queue.then(task).catch((err) => report(err instanceof Error ? err.message : String(err)));
  }

  function start(state: RoomState) {
    const mine = ++version;
    live = null;
    misses = 0;
    restarts = 0;
    stuck(false);
    clearTimeout(timer);
    enqueue(() => run(state, mine));
  }

  return {
    adjust() {
      const state = latest;
      const id = live;
      if (!state?.playing || !id) return;
      const mine = ++version;
      clearTimeout(timer);
      enqueue(async () => {
        if (mine !== version) return;
        try {
          await provider.seek(target(state));
        } finally {
          scheduleCheck(state, id, mine, 0, RECHECK_MS);
        }
      });
    },
    rejoin() {
      if (latest) start(latest);
    },
    update(state: RoomState) {
      latest = state;
      const playback = JSON.stringify([state.track, state.playing, state.positionMs, state.updatedAt]);
      if (playback === lastPlayback) return;
      lastPlayback = playback;
      start(state);
    },
    settled: () => queue,
  };
}
