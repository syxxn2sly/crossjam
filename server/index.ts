import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, Person, ServerMessage } from "../shared/types.ts";
import { appleDeveloperToken } from "./appleToken.ts";
import { recommend, songKey } from "./recommend.ts";
import { allowed, searchCatalog } from "./search.ts";
import { advance, applyCommand, cleanName, emptyRoom, needsSuggestion, suggest } from "./room.ts";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";
const PUBLIC = new URL("../public/", import.meta.url);

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/icon-180.png": ["icon-180.png", "image/png"],
  "/icon-192.png": ["icon-192.png", "image/png"],
  "/icon-512.png": ["icon-512.png", "image/png"],
};

async function publicUrl(): Promise<string> {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  try {
    const res = await fetch("http://127.0.0.1:20241/quicktunnel", { signal: AbortSignal.timeout(1000) });
    const { hostname } = (await res.json()) as { hostname?: string };
    return hostname ? `https://${hostname}` : "";
  } catch {
    return "";
  }
}

async function appleToken(origin?: string): Promise<string | null> {
  const { APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY, APPLE_PRIVATE_KEY_PATH } = process.env;
  if (!APPLE_TEAM_ID || !APPLE_KEY_ID || !(APPLE_PRIVATE_KEY || APPLE_PRIVATE_KEY_PATH)) return null;
  const privateKeyPem = APPLE_PRIVATE_KEY?.replace(/\\n/g, "\n") ?? (await readFile(APPLE_PRIVATE_KEY_PATH!, "utf8"));
  return appleDeveloperToken({ teamId: APPLE_TEAM_ID, keyId: APPLE_KEY_ID, privateKeyPem, origin });
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  const send = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };
  try {
    if (path === "/api/config") {
      return send(200, "application/json", JSON.stringify({ spotifyClientId: process.env.SPOTIFY_CLIENT_ID ?? "", publicUrl: await publicUrl() }));
    }
    if (path === "/api/apple-token") {
      const token = await appleToken(process.env.PUBLIC_URL?.replace(/\/$/, ""));
      if (!token) return send(503, "text/plain", "Apple Music is not configured. Fill in the APPLE_ values in .env.");
      return send(200, "text/plain", token);
    }
    if (path === "/api/search") {
      const term = (new URL(req.url!, "http://x").searchParams.get("q") ?? "").trim().slice(0, 100);
      const who = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress).split(",")[0];
      if (!allowed(who)) return send(429, "text/plain", "Too many searches. Wait a minute.");
      const token = await appleToken();
      if (!token) return send(503, "text/plain", "Search is not configured.");
      return send(200, "application/json", JSON.stringify(term.length < 2 ? [] : await searchCatalog(term, token)));
    }
    const file = FILES[path];
    if (!file) return send(404, "text/plain", "Not found");
    send(200, file[1], await readFile(new URL(file[0], PUBLIC)));
  } catch (err) {
    console.error(err);
    send(500, "text/plain", "Server error. Check the terminal.");
  }
});

const wss = new WebSocketServer({
  server,
  path: "/ws",
  maxPayload: 4096,
  verifyClient: ({ origin, req }: { origin: string; req: { headers: { host?: string } } }) =>
    URL.canParse(origin) && new URL(origin).host === req.headers.host,
});

const MAX_ROOMS = 500;
const EMPTY_ROOM_TTL_MS = 10 * 60 * 1000;

interface Room {
  state: ReturnType<typeof emptyRoom>;
  clients: Set<WebSocket>;
  listeners: Map<WebSocket, Person>;
  played: Set<string>;
  suggesting?: boolean;
  endTimer?: NodeJS.Timeout;
  expiry?: NodeJS.Timeout;
}

const rooms = new Map<string, Room>();
const send = (ws: WebSocket, msg: ServerMessage) => ws.send(JSON.stringify(msg));

function broadcast(room: Room, msg: ServerMessage) {
  for (const client of room.clients) {
    if (client.readyState === client.OPEN) send(client, msg);
  }
}

const peopleFor = (room: Room, viewer: WebSocket): ServerMessage => ({
  type: "listeners",
  people: Array.from(room.listeners, ([ws, person]) => ({ ...person, you: ws === viewer })),
});

function shareListeners(room: Room) {
  for (const client of room.clients) {
    if (client.readyState === client.OPEN) send(client, peopleFor(room, client));
  }
}

async function fillSuggestion(room: Room) {
  if (room.suggesting || !needsSuggestion(room.state)) return;
  room.suggesting = true;
  try {
    const token = await appleToken();
    const track = token && (await recommend(room.state.track!, room.played, token));
    if (track && needsSuggestion(room.state)) {
      room.played.add(songKey(track));
      setState(room, suggest(room.state, track));
    }
  } catch (err) {
    console.error(err);
  } finally {
    room.suggesting = false;
  }
}

function setState(room: Room, next: Room["state"]) {
  room.state = next;
  broadcast(room, { type: "state", state: next });
  if (next.track) room.played.add(songKey(next.track));
  if (room.played.size > 200) room.played.delete(room.played.values().next().value!);
  void fillSuggestion(room);
  clearTimeout(room.endTimer);
  if (next.playing && next.track) {
    const remaining = next.updatedAt + next.track.durationMs - next.positionMs - Date.now();
    room.endTimer = setTimeout(() => setState(room, advance(room.state, Date.now())), Math.max(0, remaining) + 500);
  }
}

wss.on("connection", (ws, req) => {
  ws.on("error", console.error);
  const id = new URL(req.url ?? "/", "http://x").searchParams.get("room") ?? "";
  if (!/^[a-z2-9]{8}$/.test(id) || (!rooms.has(id) && rooms.size >= MAX_ROOMS)) return ws.close(1008);
  const room: Room = rooms.get(id) ?? { state: emptyRoom(), clients: new Set<WebSocket>(), listeners: new Map(), played: new Set<string>() };
  rooms.set(id, room);
  clearTimeout(room.expiry);
  room.clients.add(ws);
  send(ws, { type: "state", state: room.state });
  send(ws, peopleFor(room, ws));
  ws.on("close", () => {
    room.clients.delete(ws);
    if (room.listeners.delete(ws)) shareListeners(room);
    if (room.clients.size) return;
    room.expiry = setTimeout(() => {
      clearTimeout(room.endTimer);
      rooms.delete(id);
    }, EMPTY_ROOM_TTL_MS);
  });
  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg?.type === "ping") return send(ws, { type: "pong", sentAt: msg.sentAt, serverTime: Date.now() });
    if (msg?.type === "hello") {
      if (!["Spotify", "Apple Music", "Guest"].includes(msg.service)) return;
      room.listeners.set(ws, { name: cleanName(msg.name), service: msg.service });
      return shareListeners(room);
    }
    const next = msg && applyCommand(room.state, msg, Date.now(), room.listeners.get(ws)?.name);
    if (next) setState(room, next);
  });
});

server.listen(PORT, HOST, () => console.log(`Crossjam running at http://${HOST}:${PORT}`));
