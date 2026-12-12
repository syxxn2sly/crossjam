import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/types.ts";
import { appleDeveloperToken } from "./appleToken.ts";
import { advance, applyCommand, emptyRoom } from "./room.ts";

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC = new URL("../public/", import.meta.url);

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  const send = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };
  try {
    if (path === "/api/config") {
      return send(200, "application/json", JSON.stringify({ spotifyClientId: process.env.SPOTIFY_CLIENT_ID ?? "" }));
    }
    if (path === "/api/apple-token") {
      const { APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY_PATH } = process.env;
      if (!APPLE_TEAM_ID || !APPLE_KEY_ID || !APPLE_PRIVATE_KEY_PATH) {
        return send(503, "text/plain", "Apple Music is not configured. Fill in the APPLE_ values in .env.");
      }
      const privateKeyPem = await readFile(APPLE_PRIVATE_KEY_PATH, "utf8");
      return send(200, "text/plain", appleDeveloperToken({ teamId: APPLE_TEAM_ID, keyId: APPLE_KEY_ID, privateKeyPem }));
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

let room = emptyRoom();
const send = (ws: WebSocket, msg: ServerMessage) => ws.send(JSON.stringify(msg));

let endTimer: NodeJS.Timeout | undefined;

function setRoom(next: typeof room) {
  room = next;
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) send(client, { type: "state", state: room });
  }
  clearTimeout(endTimer);
  if (room.playing && room.track) {
    const remaining = room.updatedAt + room.track.durationMs - room.positionMs - Date.now();
    endTimer = setTimeout(() => setRoom(advance(room, Date.now())), Math.max(0, remaining) + 500);
  }
}

wss.on("connection", (ws) => {
  send(ws, { type: "state", state: room });
  ws.on("error", console.error);
  ws.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg?.type === "ping") return send(ws, { type: "pong", sentAt: msg.sentAt, serverTime: Date.now() });
    const next = msg && applyCommand(room, msg, Date.now());
    if (next) setRoom(next);
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`Crossjam running at http://127.0.0.1:${PORT}`));
