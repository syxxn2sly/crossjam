import { clockOffset, expectedPosition } from "../shared/sync.ts";
import type { ClientMessage, QueueItem, RoomState, ServerMessage, Track } from "../shared/types.ts";
import { appleAuthorized, appleReady, connectApple, disconnectApple, prepareApple } from "./apple.ts";
import { setUpInstall } from "./install.ts";
import { createLyricsCard } from "./lyrics.ts";
import { createFollower } from "./player.ts";
import type { Provider } from "./provider.ts";
import { disconnectSpotify, finishSpotifyLogin, spotifyProvider, startSpotifyLogin } from "./spotify.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => { $("status").textContent = text; };
const fail = (err: unknown) => status(err instanceof Error ? err.message : String(err));

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const newRoomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => ALPHABET[n % 32]).join("");
const roomId = new URLSearchParams(location.search).get("room") ?? localStorage.getItem("room") ?? newRoomId();
localStorage.setItem("room", roomId);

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
  renderListeners([]);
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

function queueRow({ key, track, suggested }: QueueItem, index: number, length: number) {
  const art = element(track.artworkUrl ? "img" : "span", "thumb");
  if (art instanceof HTMLImageElement) {
    art.src = track.artworkUrl!;
    art.alt = "";
  }
  const text = element("span", "text");
  const artist = suggested ? `Suggested \u00b7 ${track.artist}` : track.artist;
  text.append(element("span", "name", track.title), element("span", "muted", artist));
  const action = (symbol: string, label: string, disabled: boolean, msg: ClientMessage) => {
    const button = element("button", "icon", symbol) as HTMLButtonElement;
    button.setAttribute("aria-label", `${label} ${track.title}`);
    button.disabled = disabled;
    button.onclick = () => send(msg);
    return button;
  };
  const item = element("li", "row");
  item.append(
    art,
    text,
    action("\u2191", "Move up", index === 0, { type: "move", key, by: -1 }),
    action("\u2193", "Move down", index === length - 1, { type: "move", key, by: 1 }),
    action("\u2715", "Remove", false, { type: "remove", key }),
  );
  return item;
}

function renderListeners(services: string[]) {
  const count = services.length;
  $("listeners").textContent = count ? `${count} in ${roomId}` : roomId;
  $("listeners").title = services.join(", ");
}

function sayHello() {
  if (provider) send({ type: "hello", service: provider.name as "Spotify" | "Apple Music" });
}

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

let scrubbing = false;
let lyricsCard: ReturnType<typeof createLyricsCard> | null = null;

function showPosition(position: number, duration: number) {
  $("track").style.setProperty("--p", String(duration ? position / duration : 0));
  $("elapsed").textContent = clock(position);
  lyricsCard?.setPosition(position);
  $("length").textContent = clock(duration);
}

function renderProgress() {
  if (scrubbing) return;
  const duration = room?.track?.durationMs ?? 0;
  const position = room && duration ? Math.min(expectedPosition(room, Date.now() + offset), duration) : 0;
  $<HTMLInputElement>("seek").value = String(duration ? Math.round((position / duration) * 1000) : 0);
  showPosition(position, duration);
}

function setUpScrubbing() {
  const seek = $<HTMLInputElement>("seek");
  const chosen = () => (Number(seek.value) / 1000) * (room?.track?.durationMs ?? 0);
  const release = () => setTimeout(() => {
    scrubbing = false;
    renderProgress();
  }, 0);
  seek.oninput = () => {
    scrubbing = true;
    showPosition(chosen(), room?.track?.durationMs ?? 0);
  };
  seek.onchange = () => {
    const positionMs = Math.round(chosen());
    scrubbing = false;
    send({ type: "seek", positionMs });
    if (room) room = { ...room, positionMs, updatedAt: Date.now() + offset };
    renderProgress();
  };
  seek.onpointerup = release;
  seek.onpointercancel = release;
}

function render(state: RoomState) {
  const track = state.track;
  $("now").textContent = track?.title ?? "Nothing playing";
  $("artist").textContent = track?.artist ?? "Search for a song below";
  const art = $<HTMLImageElement>("art");
  art.hidden = !track?.artworkUrl;
  if (track?.artworkUrl) art.src = track.artworkUrl;
  $("play").classList.toggle("playing", state.playing);
  $("play").setAttribute("aria-label", state.playing ? "Pause" : "Play");
  $("disc").classList.toggle("spinning", state.playing);
  $<HTMLButtonElement>("play").disabled = !track;
  $<HTMLButtonElement>("skip").disabled = !track;
  $<HTMLInputElement>("seek").disabled = !track;
  $("queue").replaceChildren(...state.queue.map((item, i) => queueRow(item, i, state.queue.length)));
  $("upnext").hidden = !track;
  $<HTMLInputElement>("autoplay").checked = state.autoplay;
  lyricsCard?.setTrack(track);
  renderProgress();
}

function connectSocket() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?room=${roomId}`);
  socket.onopen = () => {
    bestRoundTrip = Infinity;
    for (let i = 0; i < 5; i++) setTimeout(ping, i * 200);
    sayHello();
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
    } else if (msg.type === "listeners") {
      renderListeners(msg.services);
    } else {
      room = msg.state;
      render(room);
      follower?.update(room);
    }
  };
}

function connected(next: Provider) {
  provider = next;
  sayHello();
  follower = createFollower(next, () => Date.now() + offset, status);
  $("login").hidden = true;
  $("jam").hidden = false;
  status("Pick a song to start.");
  if (room) follower.update(room);
}

function setUpSession() {
  $("fresh").onclick = () => location.assign(`/?room=${newRoomId()}`);
  $("disconnect").onclick = async () => {
    if (provider?.name === "Spotify") disconnectSpotify();
    else await disconnectApple().catch(fail);
    location.reload();
  };
}

async function main() {
  setUpSession();
  showInvite();
  setUpJoin();
  setUpScrubbing();
  lyricsCard = createLyricsCard($("flip"), $("lines"), $("fliphint"));
  setUpInstall($("install"), $("howto"));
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
  prepareApple()
    .then(() => {
      if (appleAuthorized()) $("apple").textContent = "Continue with Apple Music";
    })
    .catch(() => {});
  $("play").onclick = () => send({ type: room?.playing ? "pause" : "play" });
  setInterval(renderProgress, 500);
  $("autoplay").onchange = () => send({ type: "autoplay", on: $<HTMLInputElement>("autoplay").checked });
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
