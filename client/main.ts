import { clockOffset, expectedPosition } from "../shared/sync.ts";
import type { ClientMessage, RoomState, ServerMessage, Track } from "../shared/types.ts";
import { appleReady, connectApple, prepareApple } from "./apple.ts";
import { createFollower } from "./player.ts";
import type { Provider } from "./provider.ts";
import { finishSpotifyLogin, spotifyProvider, startSpotifyLogin } from "./spotify.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => { $("status").textContent = text; };
const fail = (err: unknown) => status(err instanceof Error ? err.message : String(err));

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const newRoomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => ALPHABET[n % 32]).join("");
const roomId = new URLSearchParams(location.search).get("room") ?? sessionStorage.getItem("room") ?? newRoomId();
sessionStorage.setItem("room", roomId);

function showRoomInUrl() {
  history.replaceState(null, "", `/?room=${roomId}`);
}

let publicUrl = "";

async function findPublicUrl() {
  const config = await (await fetch("/api/config")).json();
  publicUrl = config.publicUrl;
}

function setUpJoin() {
  $("join").onsubmit = (event) => {
    event.preventDefault();
    const typed = $<HTMLInputElement>("code").value.trim().toLowerCase();
    const code = (typed.split("room=")[1] ?? typed).replace(/[\s-]/g, "");
    if (!/^[a-z2-9]{8}$/.test(code)) return status("That code doesn't look right. It's 8 letters and numbers.");
    location.assign(`/?room=${code}`);
  };
}

function showInvite() {
  $("room").textContent = `Room ${roomId}`;
  setInterval(() => findPublicUrl().catch(() => {}), 5000);
  findPublicUrl().catch(() => {});
  $("invite").onclick = () => {
    const local = location.hostname === "127.0.0.1";
    if (local && !publicUrl) return status("No public link yet. Start the tunnel, wait a few seconds and try again.");
    const link = `${publicUrl || location.origin}/?room=${roomId}`;
    navigator.clipboard.writeText(link).then(() => status("Invite link copied.")).catch(() => status(link));
  };
}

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

function element(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function songRow(track: Track, hint: string, label: string, onClick: () => void) {
  const art = element(track.artworkUrl ? "img" : "span", "thumb");
  if (art instanceof HTMLImageElement) {
    art.src = track.artworkUrl!;
    art.alt = "";
  }
  const text = element("span", "text");
  text.append(element("span", "name", track.title), element("span", "muted", track.artist));
  const button = element("button", "row");
  button.setAttribute("aria-label", `${label} ${track.title} by ${track.artist}`);
  button.append(art, text, element("span", "hint", hint));
  button.onclick = onClick;
  const item = document.createElement("li");
  item.append(button);
  return item;
}

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function renderProgress() {
  const duration = room?.track?.durationMs ?? 0;
  const position = room && duration ? Math.min(expectedPosition(room, Date.now() + offset), duration) : 0;
  $("bar").style.width = `${duration ? (position / duration) * 100 : 0}%`;
  $("elapsed").textContent = clock(position);
  $("length").textContent = clock(duration);
}

function render(state: RoomState) {
  const track = state.track;
  $("now").textContent = track?.title ?? "Nothing playing";
  $("artist").textContent = track?.artist ?? "Search for a song below";
  const art = $<HTMLImageElement>("art");
  art.hidden = !track?.artworkUrl;
  if (track?.artworkUrl) art.src = track.artworkUrl;
  $("play").textContent = state.playing ? "Pause" : "Play";
  $("disc").classList.toggle("spinning", state.playing);
  $<HTMLButtonElement>("play").disabled = !track;
  $<HTMLButtonElement>("skip").disabled = !track;
  $("queue").replaceChildren(
    ...state.queue.map(({ key, track }) => songRow(track, "\u2715", "Remove", () => send({ type: "remove", key }))),
  );
  $("upnext").hidden = state.queue.length === 0;
  renderProgress();
}

function connectSocket() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?room=${roomId}`);
  socket.onopen = () => {
    bestRoundTrip = Infinity;
    for (let i = 0; i < 5; i++) setTimeout(ping, i * 200);
  };
  socket.onclose = (event) => {
    if (event.code === 1008) return status("That room link isn't valid, or the server is full.");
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
      render(room);
      follower?.update(room);
    }
  };
}

function connected(next: Provider) {
  provider = next;
  follower = createFollower(next, () => Date.now() + offset, status);
  $("login").hidden = true;
  $("jam").hidden = false;
  $("who").textContent = next.name;
  status("Pick a song to start.");
  if (room) follower.update(room);
}

async function main() {
  showInvite();
  setUpJoin();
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
  $("play").onclick = () => send({ type: room?.playing ? "pause" : "play" });
  setInterval(renderProgress, 500);
  $("skip").onclick = () => send({ type: "skip" });

  $("search").onsubmit = async (event) => {
    event.preventDefault();
    const text = $<HTMLInputElement>("query").value.trim();
    if (!text || !provider) return;
    try {
      const results = await provider.search(text);
      $("results").replaceChildren(
        ...results.map((song) =>
          songRow(song, "+", "Add", () => {
            const { isrc, title, artist, durationMs, artworkUrl } = song;
            send({ type: "add", track: { isrc, title, artist, durationMs, artworkUrl } });
            status(`Added ${title}.`);
            $("results").replaceChildren();
          }),
        ),
      );
      if (!results.length) status("No results.");
    } catch (err) {
      fail(err);
    }
  };

  if (spotifyClientId && (await finishSpotifyLogin(spotifyClientId))) {
    connected(spotifyProvider(spotifyClientId));
  }
  showRoomInUrl();
}

main().catch(fail);
