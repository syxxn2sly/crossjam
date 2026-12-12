import { clockOffset } from "../shared/sync.ts";
import type { ClientMessage, RoomState, ServerMessage } from "../shared/types.ts";
import { appleReady, connectApple, prepareApple } from "./apple.ts";
import { createFollower } from "./player.ts";
import type { Provider } from "./provider.ts";
import { finishSpotifyLogin, spotifyProvider, startSpotifyLogin } from "./spotify.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => { $("status").textContent = text; };
const fail = (err: unknown) => status(err instanceof Error ? err.message : String(err));

let offset = 0;
let bestRoundTrip = Infinity;
let room: RoomState | null = null;
let provider: Provider | null = null;
let follower: ReturnType<typeof createFollower> | null = null;
let socket: WebSocket;

const send = (msg: ClientMessage) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
};
const ping = () => send({ type: "ping", sentAt: Date.now() });

function renderQueue(state: RoomState) {
  $("queue").replaceChildren(
    ...state.queue.map(({ key, track }) => {
      const button = document.createElement("button");
      button.textContent = `✕ ${track.title} · ${track.artist}`;
      button.title = "Remove from queue";
      button.onclick = () => send({ type: "remove", key });
      const item = document.createElement("li");
      item.append(button);
      return item;
    }),
  );
  $("upnext").hidden = state.queue.length === 0;
}

function connectSocket() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.onopen = () => {
    bestRoundTrip = Infinity;
    for (let i = 0; i < 5; i++) setTimeout(ping, i * 200);
  };
  socket.onclose = () => {
    status("Lost connection. Reconnecting…");
    setTimeout(connectSocket, 2000);
  };
  socket.onmessage = (event) => {
    const msg: ServerMessage = JSON.parse(event.data);
    if (msg.type === "pong") {
      const now = Date.now();
      if (now - msg.sentAt < bestRoundTrip) {
        bestRoundTrip = now - msg.sentAt;
        offset = clockOffset(msg.sentAt, msg.serverTime, now);
      }
    } else {
      room = msg.state;
      $("now").textContent = room.track ? `${room.track.title} · ${room.track.artist}` : "Nothing loaded";
      renderQueue(room);
      follower?.update(room);
    }
  };
}

function connected(next: Provider) {
  provider = next;
  follower = createFollower(next, () => Date.now() + offset, status);
  $("login").hidden = true;
  $("jam").hidden = false;
  $("who").textContent = `Connected with ${next.name}`;
  status("Pick a song to start.");
  if (room) follower.update(room);
}

async function main() {
  connectSocket();
  const { spotifyClientId } = await (await fetch("/api/config")).json();

  $("spotify").onclick = () => {
    if (!spotifyClientId) return status("Add SPOTIFY_CLIENT_ID to .env and restart.");
    startSpotifyLogin(spotifyClientId).catch(fail);
  };
  $("apple").onclick = () => {
    if (appleReady()) {
      status("Opening Apple sign-in…");
      connectApple().then(connected).catch(fail);
    } else {
      status("Loading Apple Music…");
      prepareApple().then(() => status("Ready. Tap Connect Apple Music again.")).catch(fail);
    }
  };
  prepareApple().catch(() => {});
  $("play").onclick = () => send({ type: "play" });
  $("pause").onclick = () => send({ type: "pause" });
  $("skip").onclick = () => send({ type: "skip" });

  $("search").onsubmit = async (event) => {
    event.preventDefault();
    const text = $<HTMLInputElement>("query").value.trim();
    if (!text || !provider) return;
    try {
      const results = await provider.search(text);
      $("results").replaceChildren(
        ...results.map((song) => {
          const button = document.createElement("button");
          button.textContent = `${song.title} · ${song.artist}`;
          button.onclick = () => {
            const { isrc, title, artist, durationMs } = song;
            send({ type: "add", track: { isrc, title, artist, durationMs } });
            status(`Added ${title}.`);
            $("results").replaceChildren();
          };
          const item = document.createElement("li");
          item.append(button);
          return item;
        }),
      );
      if (!results.length) status("No results.");
    } catch (err) {
      fail(err);
    }
  };

  if (spotifyClientId && (await finishSpotifyLogin(spotifyClientId))) {
    connected(spotifyProvider(spotifyClientId));
  }
}

main().catch(fail);
