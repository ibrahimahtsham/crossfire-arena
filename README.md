# Crossfire Arena

A simple browser-based multiplayer FPS. One Node.js server serves the game,
a WebSocket game loop, and a password-gated admin panel — all from a single
port, all in one Docker container. Deployed via ngrok's free tier.

## Stack

- **Server**: Express + `ws` (WebSocket), single port, single container.
- **Game rendering**: Three.js (loaded from CDN, no build step) with pointer-lock
  mouselook, hitscan shooting, server-authoritative health/kills/respawns.
- **Storage**: SQLite (`better-sqlite3`) — logs every connection (IP, name,
  user agent, timestamp) to `data/app.db` for the admin panel.
- **Networking**: WebSocket over the one ngrok HTTP tunnel. No UDP —
  ngrok's free tier doesn't support UDP tunnels (that needs a paid plan +
  TURN relay), and it isn't needed for a small browser FPS like this.

## Local dev (Windows, optional)

You don't need Node installed anywhere to *deploy* this (Docker handles that),
but if you want to run it locally to iterate on the frontend:

```
npm install
copy .env.example .env
npm start
```

Then open `http://localhost:8080`.

## Deploying on the Arch Chromebook

One-time setup:

```bash
git clone <your-repo-url> crossfire-arena
cd crossfire-arena
chmod +x deploy.sh
```

Every time you want to deploy the latest code:

```bash
./deploy.sh
```

This script:
1. `git pull`s the latest code (skip with `./deploy.sh --no-pull`).
2. Creates `.env` from `.env.example` if missing (edit `ADMIN_PASSWORD` after!).
3. Stops any previously running container for this app (`docker compose down`).
4. Rebuilds and starts the container (`docker compose up -d --build`) on host
   port `8082` (configurable via `HOST_PORT` env var — chosen to not collide
   with other projects like `contamination-zone` on `8081`).
5. Waits for `/healthz` to respond.
6. Kills any already-running ngrok agent (free tier = one tunnel at a time),
   then starts a fresh `ngrok http 8082` in the background.
7. Reads the public URL from ngrok's local API (`127.0.0.1:4040/api/tunnels`)
   and prints the game link and the admin link.

Logs go to `ngrok-crossfire-arena.log`. The ngrok agent's PID is saved to
`.ngrok-crossfire-arena.pid` (both are gitignored).

## Checking / stopping things manually

**Docker** (you already know this one):
```bash
sudo docker ps                    # running containers
sudo docker compose logs -f       # tail this app's logs
sudo docker compose down          # stop + remove this app's container
```
(`sudo` is needed because this user isn't in the `docker` group on this box —
run `sudo usermod -aG docker $USER && newgrp docker` once if you'd rather
drop the `sudo` everywhere, including in `deploy.sh`.)

**ngrok** — same idea, just different commands:
```bash
pgrep -fa ngrok                                   # is an ngrok process running? (shows PID + full command)
curl -s http://127.0.0.1:4040/api/tunnels | head  # inspect the active tunnel (URL etc.) without touching it
pkill -f "ngrok http"                             # stop it
```
ngrok also runs a local web dashboard on port 4040 while it's active. From
your Windows PC you can tunnel to it over SSH to view it in a browser:
```bash
ssh -L 4040:localhost:4040 siamax@archbook
```
then open `http://localhost:4040` on Windows.

`deploy.sh` already does the "check for a running ngrok, kill it, start a
new one" dance for you — the commands above are for when you want to poke
at it by hand.

## Admin panel

Visit `<ngrok-url>/admin`, enter the password from `.env` (`ADMIN_PASSWORD`).
Shows currently-online players and the full connection log (name, IP, user
agent, timestamp) recorded in SQLite. Session is a plain httpOnly cookie,
good enough for a single trusted admin — not meant to withstand serious
attack.

## Known simplifications (v1)

- Movement/collision is client-side only; the server trusts reported
  positions for hit-scan targeting. Fine for playing with friends, not
  cheat-proof.
- One map (`maps/arena.json`). Add more wall layouts there and wire up a
  map picker later if you want variety.
- No jumping/verticality — flat arena, keeps collision simple.
- Health regen/ammo/weapons aren't modeled — unlimited semi-auto hitscan
  with a 150ms fire-rate cap, 25 damage per hit, 3s respawn.
