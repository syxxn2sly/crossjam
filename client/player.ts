import { pickMatch } from "../shared/matching.ts";
import { correction, expectedPosition } from "../shared/sync.ts";
import type { RoomState, Track } from "../shared/types.ts";
import type { Provider } from "./provider.ts";

const CHECK_EVERY_MS = 3000;
const RECHECK_MS = 1500;

export function createFollower(
  provider: Provider,
  serverNow: () => number,
  report: (status: string) => void,
) {
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let matched: { key: string; id: string | null } | null = null;

  let lastPlayback = "";
  let hadTrack = false;
  let leadMs = 0;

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
    await provider.playAt(id, () => target(state));
    report("Playing in sync.");
    scheduleCheck(state, id, mine, 0, RECHECK_MS);
  }

  const target = (state: RoomState) => Math.max(0, expectedPosition(state, serverNow()) + leadMs);

  function scheduleCheck(state: RoomState, id: string, mine: number, tries: number, delay: number) {
    timer = setTimeout(() => {
      enqueue(async () => {
        if (mine !== version) return;
        const actual = await provider.position(id);
        const expected = expectedPosition(state, serverNow());
        if (mine !== version || expected >= state.track!.durationMs) return;
        const lead = actual === null ? null : correction(actual, expected, leadMs, tries);
        if (lead === null) return scheduleCheck(state, id, mine, tries, CHECK_EVERY_MS);
        leadMs = lead;
        await provider.seek(target(state));
        scheduleCheck(state, id, mine, tries + 1, RECHECK_MS);
      });
    }, delay);
  }

  function enqueue(task: () => Promise<void>) {
    queue = queue.then(task).catch((err) => report(err instanceof Error ? err.message : String(err)));
  }

  return {
    update(state: RoomState) {
      const playback = JSON.stringify([state.track, state.playing, state.positionMs, state.updatedAt]);
      if (playback === lastPlayback) return;
      lastPlayback = playback;
      const mine = ++version;
      clearTimeout(timer);
      enqueue(() => run(state, mine));
    },
    settled: () => queue,
  };
}
