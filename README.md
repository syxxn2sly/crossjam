# Crossjam

Listen together across Spotify and Apple Music. Each person plays from their own account. No audio is sent between listeners.

Live at https://crossjam.syaan.xyz

## Features

- Rooms you join by link or code
- Nicknames, a list of who's in and who added each song
- Shared queue with search as you type, reorder, remove, skip and scrub
- Autoplay suggestions when the queue runs out
- Lyrics on the back of the record, from LRCLIB
- Guest mode with no sign-in
- Sync nudge buttons and a rejoin button
- Screen stays on while music plays, where the browser allows it
- Installable from the browser

## Joining

Pick a nickname, then:

- **Spotify:** needs Premium, and the app owner has to add you under User Management first. Open Spotify on your device before you connect.
- **Apple Music:** needs a subscription.
- **Guest:** add, skip and pause like everyone else. Open the song in your own app and press play. It won't sync by itself.

## Sync

Crossjam tells each music app when to start and where to jump. It can't be exact: apps respond at different speeds and Bluetooth headphones add delay. If you're out of time, tap **I'm ahead** or **I'm behind**.

## Run it yourself

Needs Node 20.6 or newer.

```
npm install
cp .env.example .env
npm start
```

Open http://127.0.0.1:3000

- **Spotify:** create an app at developer.spotify.com, add the redirect URI `http://127.0.0.1:3000/`, and put the Client ID in `.env`.
- **Apple Music:** create a MusicKit key in the Apple Developer portal, put the `.p8` file in this folder, and fill in the `APPLE_` values in `.env`.

## Deploying

Build with `npm install && npm run build` and start with `npm run serve`. Set these variables on the host:

| Variable | Value |
| --- | --- |
| `HOST` | `0.0.0.0` |
| `PUBLIC_URL` | your site's address |
| `SPOTIFY_CLIENT_ID` | from your Spotify app |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID` | from the Apple Developer portal |
| `APPLE_PRIVATE_KEY` | contents of the `.p8` file |
| `APPLE_STOREFRONT` | optional, defaults to `ca` |

Add `https://your-site/` as a redirect URI in the Spotify app.

Rooms and queues are kept in memory, so a restart clears them.

## Limits

Spotify's personal tier allows the owner and up to five added users, for non-commercial use. Its developer policy effective January 7, 2027 also bars combining Spotify with other services, lyrics included. Check it before sharing this more widely.
