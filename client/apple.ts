import type { Candidate } from "../shared/matching.ts";
import type { Provider } from "./provider.ts";

declare const MusicKit: any;

function loadMusicKit(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as any).MusicKit) return resolve();
    document.addEventListener("musickitloaded", () => resolve(), { once: true });
    const script = document.createElement("script");
    script.src = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
    script.onerror = () => reject(new Error("Could not load MusicKit."));
    document.head.append(script);
  });
}

const toCandidate = (song: any): Candidate => ({
  id: song.id,
  isrc: song.attributes.isrc,
  title: song.attributes.name,
  artist: song.attributes.artistName,
  durationMs: song.attributes.durationInMillis,
  artworkUrl: song.attributes.artwork?.url.replace("{w}", "600").replace("{h}", "600"),
});

let instance: any = null;
let preparing: Promise<void> | null = null;

export const appleReady = () => instance !== null;
export const appleAuthorized = () => instance?.isAuthorized === true;

export async function disconnectApple(): Promise<void> {
  await instance?.unauthorize();
}

export function prepareApple(): Promise<void> {
  preparing ??= configure().catch((err) => {
    preparing = null;
    throw err;
  });
  return preparing;
}

async function configure(): Promise<void> {
  const res = await fetch("/api/apple-token");
  const developerToken = await res.text();
  if (!res.ok) throw new Error(developerToken);
  await loadMusicKit();
  await MusicKit.configure({ developerToken, app: { name: "Crossjam", build: "0.1.0" } });
  instance = MusicKit.getInstance();
}

export async function connectApple(): Promise<Provider> {
  const music = instance;
  await music.authorize();

  async function catalog(path: string, params: Record<string, string>): Promise<any> {
    const response = await music.api.music(`/v1/catalog/${music.storefrontId}/${path}`, params);
    return response.data;
  }

  const search = async (term: string): Promise<Candidate[]> => {
    const data = await catalog("search", { term, types: "songs", limit: "10" });
    return (data.results.songs?.data ?? []).map(toCandidate);
  };

  let queued = "";

  return {
    name: "Apple Music",
    search,
    async lookup({ isrc, title, artist }) {
      if (isrc) {
        const data = await catalog("songs", { "filter[isrc]": isrc });
        if (data.data.length) return data.data.map(toCandidate);
      }
      return search(`${title} ${artist.split(",")[0]}`);
    },
    async playAt(id, positionAt) {
      const fresh = queued !== id || !music.nowPlayingItem;
      if (fresh) {
        await music.setQueue({ song: id });
        queued = id;
      }
      await music.play();
      if (!fresh || positionAt() > 500) await music.seekToTime(positionAt() / 1000);
    },
    async seek(positionMs) {
      await music.seekToTime(positionMs / 1000);
    },
    async pause() {
      if (music.isPlaying) await music.pause();
    },
    async position(id) {
      if (!music.isPlaying || queued !== id) return null;
      const first = music.currentPlaybackTime;
      if (!Number.isInteger(first)) return first * 1000;
      for (let waited = 0; waited < 1200 && music.currentPlaybackTime === first; waited += 40) {
        await new Promise((r) => setTimeout(r, 40));
      }
      const next = music.currentPlaybackTime;
      return next === first ? null : next * 1000;
    },
  };
}
