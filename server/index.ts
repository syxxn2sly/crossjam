import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/types.ts";
import { appleDeveloperToken } from "./appleToken.ts";
import { advance, applyCommand, emptyRoom } from "./room.ts";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";
const PUBLIC = new URL("../public/", import.meta.url);

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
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
      const { APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY, APPLE_PRIVATE_KEY_PATH, PUBLIC_URL } = process.env;
      if (!APPLE_TEAM_ID || !APPLE_KEY_ID || !(APPLE_PRIVATE_KEY || APPLE_PRIVATE_KEY_PATH)) {
        return send(503, "text/plain", "Apple Music is not configured. Fill in the APPLE_ values in .env.");
      }
      const privateKeyPem = APPLE_PRIVATE_KEY?.replace(/\\n/g, "\n") ?? (await readFile(APPLE_PRIVATE_KEY_PATH!, "utf8"));
      const origin = PUBLIC_URL?.replace(/\/$/, "");
      return send(200, "text/plain", appleDeveloperToken({ teamId: APPLE_TEAM_ID, keyId: APPLE_KEY_ID, privateKeyPem, origin }));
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
  endTimer?: NodeJS.Timeout;
  expiry?: NodeJS.Timeout;
}

const rooms = new Map<string, Room>();
const send = (ws: WebSocket, msg: ServerMessage) => ws.send(JSON.stringify(msg));

function setState(room: Room, next: Room["state"]) {
  room.state = next;
  for (const client of room.clients) {
    if (client.readyState === client.OPEN) send(client, { type: "state", state: next });
  }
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
  const room = rooms.get(id) ?? { state: emptyRoom(), clients: new Set<WebSocket>() };
  rooms.set(id, room);
  clearTimeout(room.expiry);
  room.clients.add(ws);
  send(ws, { type: "state", state: room.state });
  ws.on("close", () => {
    room.clients.delete(ws);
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
    const next = msg && applyCommand(room.state, msg, Date.now());
    if (next) setState(room, next);
  });
});

server.listen(PORT, HOST, () => console.log(`Crossjam running at http://${HOST}:${PORT}`));
