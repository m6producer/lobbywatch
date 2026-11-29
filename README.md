# LobbyWatch

Watch YouTube together with synchronized playback and live chat. Create a lobby, share the invite, and let the host handle the remote.

## Features

- Join using a six-character lobby code or invite link.
- Host-controlled video selection, play, pause, and seeking.
- Automatic guest drift correction and a manual resync button.
- Live chat, member list, and host badges.
- Admin-only **End lobby** action that closes the room for everyone.
- Persistent lobby state and the latest 150 chat messages.
- Responsive dark interface. No accounts or YouTube API key required.

## Local setup

Requires **Node.js 22 or later** and npm.

```bash
git clone <your-repository-url>
cd <your-repository-folder>
npm install
npm run dev
```

Open **http://localhost:3000**. Create a lobby, paste a YouTube link into the host controls, and copy the invite for friends.

The basic Node server uses only built-in modules, so `npm run dev` also works before installing Cloudflare tooling. Data is saved in `.data/rooms.json`. `npm start` runs without file watching. Environment variables `PORT`, `HOST`, and `DATA_DIR` override defaults.

For other devices on your network, use `http://YOUR-PC-LAN-IP:3000`. A `localhost` invite only works on the computer opening it. Visitors outside your network need the hosted version or a tunnel.

## Deploy to Cloudflare for free

The deployment uses a **Cloudflare Worker**, static assets, and a **SQLite-backed Durable Object per lobby**. Durable Objects persist data and distribute lobby updates through hibernating WebSockets. No custom domain, D1 database, R2 bucket, or YouTube API key is required.

Create a Cloudflare account and stay on the **Workers Free** plan. Free hosting has request, compute, and storage quotas; this is intended for small watch parties, not unlimited traffic.

### Deploy from your computer

```bash
npm install
npm run cf:login
npm run build
npm run deploy
```

1. Complete the Cloudflare login in your browser.
2. Choose your account if Wrangler asks. If prompted, choose a Workers subdomain for your free address.
3. Open the `https://lobbywatch.<your-subdomain>.workers.dev` address printed after deployment.

`npm run build` checks the bundle without publishing. `npm run deploy` publishes the Worker and static assets and applies the Durable Object migration automatically. No secrets or account IDs need to be added to the repository.

To change the Worker name, edit `name` in `wrangler.jsonc` before your first deployment. Keep the Durable Object `migrations` history when updating the app. Subsequent deployments preserve cloud lobby data. Local `.data/rooms.json` is not uploaded or migrated; create new lobbies on the hosted site.

### Deploy from GitHub through Cloudflare

Push the repository to GitHub, then create a **Worker** in Cloudflare's **Workers & Pages** dashboard and connect the repository. Use the repository root and these commands:

| Setting | Value |
| --- | --- |
| Build command | `npm run build` |
| Deploy command | `npm run deploy` |
| Root directory | Repository root |

Commit `package-lock.json` for reproducible dependency installation. Choose the Workers flow: this app includes a backend and is not a static-only Pages upload. If your dashboard cannot provision the initial Durable Object migration, deploy once through Wrangler first.

### Free-plan usage

- Keep the account on **Workers Free**. The configuration does not require paid services.
- Free quotas apply. When exhausted, operations can fail; this app does not automatically upgrade your plan.
- WebSockets push state changes, avoiding one HTTP request per second per viewer. Idle connections can hibernate, and guest drift correction runs in the browser.
- YouTube delivers the video directly to each viewer. Cloudflare handles lobby state and chat, not video streaming.
- Lobby codes grant access. Share them only with intended guests. Basic in-lobby rate limits and a 100-connection cap are included; this is not a hardened service for untrusted high-volume traffic.

Check the current [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), and [workers.dev documentation](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/).

## Preview the Cloudflare runtime

```bash
npm install
npm run dev:cloudflare
```

Open **http://localhost:8787**. Wrangler emulates Workers, Durable Objects, and WebSockets locally. Data is stored in `.wrangler/`, separately from the basic Node server and production. This does not deploy anything.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Basic Node development server on port 3000 |
| `npm start` | Node server without file watching |
| `npm run dev:cloudflare` | Local Cloudflare runtime on port 8787 |
| `npm run cf:login` | Authenticate Wrangler |
| `npm run build` | Validate the deployment bundle without publishing |
| `npm run deploy` | Deploy the Worker, assets, and migration |
| `npm test` | Test the Node backend |
| `npm run test:cloudflare` | Test Workers, WebSockets, and persistence across restarts |

## Synchronization and YouTube limitations

The host shares the video ID, play/pause state, position, and server timestamp. Guests calculate the shared position and correct drift greater than approximately two seconds. Cloudflare distributes updates over authenticated WebSockets; the basic Node server refreshes state every second.

Each viewer plays their own YouTube embed. YouTube cookies stay between their browser and YouTube; LobbyWatch cannot read or share them. The host's Premium benefits do not transfer to guests.

Ads, buffering, and autoplay rules can interrupt synchronization. YouTube serves ads per viewer and does not reliably expose ad status through the player API. A viewer seeing an ad may miss content while the group continues. Visitors may need to click **Enable video & sound**. Videos whose owners disallow embedding will not play. Internet access to YouTube is required.

## Access and data

The creator's browser stores the host key. Invite links never include it. Clearing browser storage loses host access. Host keys and session tokens are private credentials. Display names are not verified identities, and the app does not implement accounts, lobby passwords, moderation, or automatic lobby expiry.

Ending a lobby blocks all new joins, chat, and playback updates for its code. Stored history is retained; ending a lobby does not erase its data.

The Node server keeps sessions in memory. Cloudflare persists sessions alongside lobby data, so authentication survives Durable Object hibernation and Worker restarts.

## Project structure

```text
public/                           Browser UI, styles, chat, YouTube player
cloudflare/worker.mjs              Worker and Lobby Durable Object
wrangler.jsonc                    Cloudflare configuration and migration
server.mjs                        Standalone Node backend
tests/lobby.test.mjs               Node API integration tests
tests/cloudflare.integration.mjs   Workers and WebSocket integration tests
```

`.data/`, `.wrangler/`, `node_modules/`, environment files, and build output are ignored by Git. Never commit Cloudflare API tokens or Wrangler credentials.
