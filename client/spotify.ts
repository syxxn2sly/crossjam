import type { Candidate } from "../shared/matching.ts";
import type { Provider } from "./provider.ts";

const SCOPES = "user-read-playback-state user-modify-playback-state";
const redirectUri = () => `${location.origin}/`;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

interface Tokens { access: string; refresh: string; expiresAt: number }

const load = (): Tokens | null => JSON.parse(localStorage.getItem("spotify") ?? "null");

export const disconnectSpotify = () => localStorage.removeItem("spotify");

async function requestTokens(params: Record<string, string>): Promise<void> {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  if (!res.ok) {
    if (params.grant_type === "refresh_token" && res.status === 400) disconnectSpotify();
    throw new Error(`Spotify login failed (${res.status}). Connect again.`);
  }
  const data = await res.json();
  const tokens: Tokens = {
    access: data.access_token,
    refresh: data.refresh_token ?? params.refresh_token,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
  localStorage.setItem("spotify", JSON.stringify(tokens));
}

export async function startSpotifyLogin(clientId: string): Promise<void> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem("pkce", JSON.stringify({ verifier, state }));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  location.assign(
    "https://accounts.spotify.com/authorize?" +
      new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: redirectUri(),
        scope: SCOPES,
        state,
        code_challenge_method: "S256",
        code_challenge: base64url(new Uint8Array(hash)),
      }),
  );
}

export async function finishSpotifyLogin(clientId: string): Promise<boolean> {
  const query = new URLSearchParams(location.search);
  const code = query.get("code");
  const saved = JSON.parse(localStorage.getItem("pkce") ?? "null");
  if (code && saved && query.get("state") === saved.state) {
    history.replaceState(null, "", "/");
    localStorage.removeItem("pkce");
    await requestTokens({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
      code_verifier: saved.verifier,
    });
  }
  return load() !== null;
}

export function spotifyProvider(clientId: string): Provider {
  async function api(path: string, init: RequestInit = {}): Promise<any> {
    let tokens = load();
    if (!tokens) throw new Error("Connect Spotify first.");
    if (Date.now() > tokens.expiresAt) {
      await requestTokens({ client_id: clientId, grant_type: "refresh_token", refresh_token: tokens.refresh });
      tokens = load()!;
    }
    const res = await fetch(`https://api.spotify.com/v1${path}`, {
      ...init,
      headers: { authorization: `Bearer ${tokens.access}`, "content-type": "application/json" },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(`Spotify: ${body?.error?.message ?? res.status}`);
    }
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  const toCandidate = (t: any): Candidate => ({
    id: t.uri,
    isrc: t.external_ids?.isrc,
    title: t.name,
    artist: t.artists.map((a: any) => a.name).join(", "),
    durationMs: t.duration_ms,
    artworkUrl: (t.album?.images?.[1] ?? t.album?.images?.[0])?.url,
  });

  const search = async (q: string): Promise<Candidate[]> => {
    const data = await api(`/search?${new URLSearchParams({ q, type: "track", limit: "10" })}`);
    return data.tracks.items.map(toCandidate);
  };

  let deviceId = "";

  async function findDevice(): Promise<string> {
    const { devices } = await api("/me/player/devices");
    const device = devices.find((d: any) => d.is_active) ?? devices.find((d: any) => !d.is_restricted);
    if (!device?.id) throw new Error("No Spotify device found. Open the Spotify app, play anything, then pause.");
    return device.id;
  }

  return {
    name: "Spotify",
    offsetMs: -500,
    search,
    async lookup({ isrc, title, artist }) {
      const byIsrc = isrc ? await search(`isrc:${isrc}`) : [];
      if (byIsrc.length) return byIsrc;
      return search(`${title} ${artist.split(",")[0]}`);
    },
    async playAt(id, positionAt) {
      deviceId = await findDevice();
      await api(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
        method: "PUT",
        body: JSON.stringify({ uris: [id], position_ms: Math.round(positionAt()) }),
      });
    },
    async seek(positionMs) {
      await api(`/me/player/seek?position_ms=${Math.round(positionMs)}&device_id=${encodeURIComponent(deviceId)}`, {
        method: "PUT",
      });
    },
    async pause() {
      const player = await api("/me/player");
      if (player?.is_playing) await api("/me/player/pause", { method: "PUT" });
    },
    async position(id) {
      const asked = Date.now();
      const player = await api("/me/player");
      const age = (Date.now() - asked) / 2;
      const item = player?.item;
      if (!player?.is_playing || !item) return null;
      return item.uri === id || item.linked_from?.uri === id ? player.progress_ms + age : null;
    },
  };
}
