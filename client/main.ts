import { clockOffset, expectedPosition } from "../shared/sync.ts";
import type { ClientMessage, Person, QueueItem, RoomState, ServerMessage, Service, Track } from "../shared/types.ts";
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
  renderPeople([]);
  setInterval(() => findPublicUrl().catch(() => {}), 5000);
  findPublicUrl().catch(() => {});
  const copy = () => {
    const local = location.hostname === "127.0.0.1";
    if (local && !publicUrl) return status("No public link yet. Start the tunnel, wait a few seconds and try again.");
    const link = `${publicUrl || location.origin}/?room=${roomId}`;
    navigator.clipboard.writeText(link).then(() => status("Invite link copied.")).catch(() => status(link));
  };
  $("invite").onclick = copy;
  $("share").onclick = copy;
}

let offset = 0;
let bestRoundTrip = Infinity;
let room: RoomState | null = null;
let provider: Provider | null = null;
let follower: ReturnType<typeof createFollower> | null = null;
let guest = false;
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

function byline(lead: string, by?: string) {
  const line = element("span", "muted", lead);
  if (!by) return line;
  line.append(" \u00b7 ", element("span", "by", by));
  return line;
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

function queueRow({ key, track, by }: QueueItem, index: number, length: number) {
  const art = element(track.artworkUrl ? "img" : "span", "thumb");
  if (art instanceof HTMLImageElement) {
    art.src = track.artworkUrl!;
    art.alt = "";
  }
  const text = element("span", "text");
  text.append(element("span", "name", track.title), byline(track.artist, by));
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

const nickname = () => localStorage.getItem("nickname") ?? "";

let wakeLock: WakeLockSentinel | null = null;
let askingToStayAwake = false;

async function keepAwake() {
  const wanted = () => !$("jam").hidden && room?.playing === true && document.visibilityState === "visible";
  if (!("wakeLock" in navigator) || askingToStayAwake) return;
  if (!wanted()) {
    await wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (wakeLock && !wakeLock.released) return;
  askingToStayAwake = true;
  wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
  askingToStayAwake = false;
  if (!wanted()) void keepAwake();
}

const NUDGE_STEP_MS = 100;
const NUDGE_SETTLE_MS = 700;
let settling: ReturnType<typeof setTimeout> | undefined;
const NUDGE_MAX_MS = 3000;
const nudge = () => Number(localStorage.getItem("nudge")) || 0;

function showNudge() {
  const ms = nudge();
  $("offset").textContent = ms ? `${ms > 0 ? "+" : "\u2212"}${(Math.abs(ms) / 1000).toFixed(1)}s` : "sync";
}

function shift(by: number) {
  const next = Math.max(-NUDGE_MAX_MS, Math.min(NUDGE_MAX_MS, nudge() + by));
  localStorage.setItem("nudge", String(next));
  showNudge();
  clearTimeout(settling);
  settling = setTimeout(() => follower?.adjust(), NUDGE_SETTLE_MS);
}

function saveName(input: HTMLInputElement): boolean {
  const name = input.value.replace(/\s+/g, " ").trim().slice(0, 20);
  if (!name) {
    status("Add a nickname first.");
    input.focus();
    return false;
  }
  localStorage.setItem("nickname", name);
  $<HTMLInputElement>("nickname").value = name;
  $<HTMLInputElement>("myname").value = name;
  status("");
  return true;
}

function renderPeople(people: Person[]) {
  $("listeners").textContent = people.length ? `${people.length} in ${roomId}` : roomId;
  $("people-list").replaceChildren(
    ...people.map(({ name, service, you }) => {
      const item = element("li", "row");
      const label = element("span", "text", name);
      if (you) label.append(element("span", "muted", "you"));
      item.append(element("span", "thumb initial", Array.from(name)[0].toUpperCase()), label, element("span", "hint", service));
      return item;
    }),
  );
}

function sayHello() {
  const service = guest ? "Guest" : (provider?.name as Service | undefined);
  if (service) send({ type: "hello", service, name: nickname() });
}

function setUpPanels() {
  const panels = [["listeners", "people"], ["info", "help"]];
  for (const [button, panel] of panels) {
    $(button).onclick = () => {
      const open = $(panel).hidden;
      for (const [other, otherPanel] of panels) {
        const show = open && otherPanel === panel;
        $(otherPanel).hidden = !show;
        $(other).setAttribute("aria-expanded", String(show));
      }
    };
  }
  $<HTMLInputElement>("nickname").value = nickname();
  $<HTMLInputElement>("myname").value = nickname();
  $("rename").onsubmit = (event) => {
    event.preventDefault();
    if (!saveName($<HTMLInputElement>("myname"))) return;
    sayHello();
    $<HTMLInputElement>("myname").blur();
  };
}

function setUpSearch() {
  let latest = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const input = $<HTMLInputElement>("query");
  const results = $("results");

  async function find(text: string) {
    if (!guest) return provider ? provider.search(text) : [];
    const res = await fetch(`/api/search?${new URLSearchParams({ q: text })}`);
    if (!res.ok) throw new Error(await res.text());
    return (await res.json()) as Track[];
  }

  async function run() {
    clearTimeout(waiting);
    const mine = ++latest;
    const text = input.value.trim();
    if (text.length < 2) return results.replaceChildren();
    try {
      const songs = await find(text);
      if (mine !== latest) return;
      if (!songs.length) return results.replaceChildren(element("li", "muted", "No matches"));
      results.replaceChildren(
        ...songs.map((song) =>
          songRow(song, "+", "Add", () => {
            const { isrc, title, artist, durationMs, artworkUrl } = song;
            send({ type: "add", track: { isrc, title, artist, durationMs, artworkUrl } });
            status(`Added ${title}.`);
            latest++;
            input.value = "";
            results.replaceChildren();
          }),
        ),
      );
    } catch (err) {
      if (mine === latest) fail(err);
    }
  }

  input.oninput = () => {
    clearTimeout(waiting);
    latest++;
    if (input.value.trim().length < 2) return results.replaceChildren();
    waiting = setTimeout(run, 300);
  };
  $("search").onsubmit = (event) => {
    event.preventDefault();
    void run();
  };
}

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

let scrubbing = false;
let lyricsCard: ReturnType<typeof createLyricsCard> | null = null;

function showPosition(position: number, duration: number) {
  $("track").style.setProperty("--p", String(duration ? position / duration : 0));
  $("elapsed").textContent = clock(position);
  $("roomat").textContent = `The room is at ${clock(position)}`;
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
  const by = state.by && state.by !== "Autoplay" ? `added by ${state.by}` : state.by;
  $("artist").replaceChildren(track ? byline(track.artist, by) : "Search for a song below");
  const term = encodeURIComponent(track ? `${track.title} ${track.artist}` : "");
  $<HTMLAnchorElement>("in-spotify").href = `https://open.spotify.com/search/${term}`;
  $<HTMLAnchorElement>("in-apple").href = `https://music.apple.com/ca/search?term=${term}`;
  $("open").hidden = !guest || !track;
  const art = $<HTMLImageElement>("art");
  art.hidden = !track?.artworkUrl;
  if (track?.artworkUrl) art.src = track.artworkUrl;
  void keepAwake();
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
      renderPeople(msg.people);
    } else {
      room = msg.state;
      render(room);
      follower?.update(room);
    }
  };
}

function enter() {
  $("login").hidden = true;
  $("jam").hidden = false;
  $("rename").hidden = false;
}

function joinAsGuest() {
  guest = true;
  localStorage.setItem("guest", "1");
  enter();
  $("disconnect").textContent = "Leave";
  sayHello();
  if (room) render(room);
  status("");
}

function connected(next: Provider) {
  localStorage.removeItem("guest");
  provider = next;
  sayHello();
  follower = createFollower(next, () => Date.now() + offset, status, (dropped) => {
    $("rejoin").hidden = !dropped;
  }, nudge);
  $("sync").hidden = false;
  enter();
  status("Pick a song to start.");
  if (room) follower.update(room);
}

function setUpSession() {
  $("fresh").onclick = () => location.assign(`/?room=${newRoomId()}`);
  $("disconnect").onclick = async () => {
    if (guest) localStorage.removeItem("guest");
    else if (provider?.name === "Spotify") disconnectSpotify();
    else await disconnectApple().catch(fail);
    location.reload();
  };
}

async function main() {
  setUpSession();
  setUpPanels();
  setUpSearch();
  showInvite();
  setUpJoin();
  setUpScrubbing();
  lyricsCard = createLyricsCard($("flip"), $("lines"), $("fliphint"));
  setUpInstall($("install"), $("howto"));
  connectSocket();
  const { spotifyClientId } = await (await fetch("/api/config")).json();

  const named = () => saveName($<HTMLInputElement>("nickname"));
  $("spotify").onclick = async () => {
    if (!named()) return;
    if (!spotifyClientId) return status("Add SPOTIFY_CLIENT_ID to .env and restart.");
    try {
      if (await finishSpotifyLogin(spotifyClientId)) return connected(spotifyProvider(spotifyClientId));
      await startSpotifyLogin(spotifyClientId);
    } catch (err) {
      fail(err);
    }
  };
  $("asguest").onclick = () => {
    if (named()) joinAsGuest();
  };
  $("apple").onclick = () => {
    if (!named()) return;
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
  $("rejoin").onclick = () => follower?.rejoin();
  $("ahead").onclick = () => shift(-NUDGE_STEP_MS);
  $("behind").onclick = () => shift(NUDGE_STEP_MS);
  showNudge();
  setInterval(renderProgress, 500);
  document.addEventListener("visibilitychange", () => void keepAwake());
  setInterval(ping, 25_000);
  $("autoplay").onchange = () => send({ type: "autoplay", on: $<HTMLInputElement>("autoplay").checked });
  $("skip").onclick = () => send({ type: "skip" });

  if (nickname() && localStorage.getItem("guest")) joinAsGuest();
  else if (nickname() && spotifyClientId && (await finishSpotifyLogin(spotifyClientId))) {
    connected(spotifyProvider(spotifyClientId));
  }
  showRoomInUrl();
}

main().catch(fail);
