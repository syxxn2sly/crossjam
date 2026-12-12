# Crossjam

Listen together across Spotify and Apple Music. Each person plays from their own account.

## Setup

Needs Node 20.6 or newer.

```
npm install
cp .env.example .env
npm start
```

Open http://127.0.0.1:3000

- **Spotify:** create an app at developer.spotify.com, add the redirect URI `http://127.0.0.1:3000/`, and put the Client ID in `.env`. Listeners need Premium and must be added under User Management.
- **Apple Music:** create a MusicKit key in the Apple Developer portal, put the `.p8` file in this folder, and fill in the `APPLE_` values in `.env`. Listeners need a subscription.

## Listening with a friend

```
cloudflared tunnel --url http://127.0.0.1:3000
```

Each jam has a room code in the address, `/?room=...`. Press **Copy invite link** and send it to your friend. Only share it with people you trust.
