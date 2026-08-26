require('dotenv').config();

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

const express = require('express');
const cookieParser = require('cookie-parser');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 8080;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme';

// ---------- database ----------
// Uses Node's built-in node:sqlite (needs Node 22.5+) instead of a native
// npm module, so there's nothing to compile on any platform/architecture.

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'app.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS connections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip TEXT,
    name TEXT,
    user_agent TEXT,
    connected_at TEXT DEFAULT (datetime('now'))
  )
`);

const insertConnection = db.prepare(
  'INSERT INTO connections (ip, name, user_agent) VALUES (?, ?, ?)'
);

function logConnection(ip, name, userAgent) {
  try {
    insertConnection.run(ip, name, userAgent || '');
  } catch (err) {
    console.error('Failed to log connection:', err.message);
  }
}

// ---------- map ----------

const map = JSON.parse(fs.readFileSync(path.join(__dirname, 'maps', 'arena.json'), 'utf8'));

function randomSpawn() {
  const spawns = map.spawns;
  return spawns[Math.floor(Math.random() * spawns.length)];
}

// returns the distance along the ray where it first enters the wall's box,
// or null if the ray misses it (slab method, box spans y:[0, w.h])
function rayIntersectsWall(origin, dir, w) {
  const min = { x: w.x - w.w / 2, y: 0, z: w.z - w.d / 2 };
  const max = { x: w.x + w.w / 2, y: w.h, z: w.z + w.d / 2 };

  let tmin = -Infinity;
  let tmax = Infinity;

  for (const axis of ['x', 'y', 'z']) {
    const o = origin[axis];
    const d = dir[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < min[axis] || o > max[axis]) return null;
      continue;
    }
    let t1 = (min[axis] - o) / d;
    let t2 = (max[axis] - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (tmax < 0) return null;
  return tmin >= 0 ? tmin : tmax;
}

function isPathBlocked(origin, dir, maxDist) {
  for (const w of map.walls) {
    const t = rayIntersectsWall(origin, dir, w);
    if (t !== null && t > 0.05 && t < maxDist) return true;
  }
  return false;
}

// ---------- express app ----------

const app = express();
app.set('trust proxy', true);
app.use(cookieParser());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress;
}

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// ---- admin auth ----

const adminSessions = new Set();

function requireAdmin(req, res, next) {
  const token = req.cookies.admin_session;
  if (token && adminSessions.has(token)) return next();
  res.status(401).json({ error: 'unauthorized' });
}

app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ ok: false, error: 'wrong password' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  adminSessions.add(token);
  res.cookie('admin_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 12 * 60 * 60 * 1000,
  });
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  const token = req.cookies.admin_session;
  if (token) adminSessions.delete(token);
  res.clearCookie('admin_session');
  res.json({ ok: true });
});

app.get('/api/admin/connections', requireAdmin, (req, res) => {
  const rows = db
    .prepare('SELECT id, ip, name, user_agent, connected_at FROM connections ORDER BY id DESC LIMIT 500')
    .all();
  res.json(rows);
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const totalConnections = db.prepare('SELECT COUNT(*) AS c FROM connections').get().c;
  const uniqueIps = db.prepare('SELECT COUNT(DISTINCT ip) AS c FROM connections').get().c;
  res.json({
    totalConnections,
    uniqueIps,
    onlineNow: players.size,
    players: [...players.values()].map((p) => ({
      name: p.name,
      ip: p.ip,
      kills: p.kills,
      deaths: p.deaths,
    })),
  });
});

// ---------- http + websocket server ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const TICK_MS = 50; // 20Hz
const RESPAWN_MS = 3000;
const HIT_DAMAGE = 25;
const HIT_RADIUS = 0.9;
const MAX_RANGE = 120;
const FIRE_COOLDOWN_MS = 150;

const players = new Map(); // id -> player state

function broadcast(msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const p of players.values()) {
    if (p.id === exceptId) continue;
    if (p.ws.readyState === p.ws.OPEN) p.ws.send(data);
  }
}

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    pos: p.pos,
    rotY: p.rotY,
    health: p.health,
    kills: p.kills,
    deaths: p.deaths,
    alive: p.alive,
    ping: p.ping,
  };
}

wss.on('connection', (ws, req) => {
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || '';
  let joined = false;
  let player = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'join') {
      if (joined) return;
      const name = String(msg.name || 'Player').trim().slice(0, 16) || 'Player';
      const id = crypto.randomBytes(8).toString('hex');
      const spawn = randomSpawn();

      player = {
        id,
        name,
        ip,
        ws,
        pos: { x: spawn.x, y: spawn.y, z: spawn.z },
        rotY: 0,
        health: 100,
        alive: true,
        kills: 0,
        deaths: 0,
        lastShot: 0,
        ping: 0,
      };
      players.set(id, player);
      joined = true;

      logConnection(ip, name, userAgent);

      send(ws, {
        type: 'welcome',
        id,
        map,
        players: [...players.values()].map(publicPlayer),
      });

      broadcast({ type: 'playerJoined', player: publicPlayer(player) }, id);
      return;
    }

    if (msg.type === 'ping') {
      send(ws, { type: 'pong', t: msg.t });
      return;
    }

    if (!joined || !player) return;

    if (msg.type === 'reportPing') {
      if (Number.isFinite(msg.ping)) player.ping = Math.max(0, Math.round(msg.ping));
      return;
    }

    if (msg.type === 'input') {
      if (!player.alive) return;
      const { pos, rotY } = msg;
      if (
        pos &&
        Number.isFinite(pos.x) &&
        Number.isFinite(pos.y) &&
        Number.isFinite(pos.z) &&
        Number.isFinite(rotY)
      ) {
        player.pos = pos;
        player.rotY = rotY;
      }
      return;
    }

    if (msg.type === 'shoot') {
      if (!player.alive) return;
      const now = Date.now();
      if (now - player.lastShot < FIRE_COOLDOWN_MS) return;
      player.lastShot = now;

      const { origin, dir } = msg;
      if (!origin || !dir) return;
      const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
      const d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };

      let hitTarget = null;
      let hitDist = Infinity;

      for (const other of players.values()) {
        if (other.id === player.id || !other.alive) continue;
        const center = { x: other.pos.x, y: other.pos.y - 0.3, z: other.pos.z };
        const oc = { x: origin.x - center.x, y: origin.y - center.y, z: origin.z - center.z };
        const b = oc.x * d.x + oc.y * d.y + oc.z * d.z;
        const c = oc.x * oc.x + oc.y * oc.y + oc.z * oc.z - HIT_RADIUS * HIT_RADIUS;
        const disc = b * b - c;
        if (disc < 0) continue;
        const t = -b - Math.sqrt(disc);
        if (t > 0 && t < MAX_RANGE && t < hitDist) {
          hitDist = t;
          hitTarget = other;
        }
      }

      if (hitTarget && isPathBlocked(origin, d, hitDist)) {
        hitTarget = null;
      }

      broadcast({
        type: 'shotFired',
        shooterId: player.id,
        origin,
        dir: d,
        hit: hitTarget ? hitTarget.id : null,
      });

      if (hitTarget) {
        hitTarget.health -= HIT_DAMAGE;
        if (hitTarget.health <= 0) {
          hitTarget.alive = false;
          hitTarget.health = 0;
          hitTarget.deaths += 1;
          player.kills += 1;

          broadcast({
            type: 'killed',
            targetId: hitTarget.id,
            shooterId: player.id,
            targetName: hitTarget.name,
            shooterName: player.name,
          });

          setTimeout(() => {
            if (!players.has(hitTarget.id)) return;
            const spawn = randomSpawn();
            hitTarget.pos = { x: spawn.x, y: spawn.y, z: spawn.z };
            hitTarget.health = 100;
            hitTarget.alive = true;
            broadcast({ type: 'respawn', id: hitTarget.id, pos: hitTarget.pos });
          }, RESPAWN_MS);
        } else {
          broadcast({
            type: 'damaged',
            targetId: hitTarget.id,
            shooterId: player.id,
            health: hitTarget.health,
          });
        }
      }
      return;
    }
  });

  ws.on('close', () => {
    if (player) {
      players.delete(player.id);
      broadcast({ type: 'playerLeft', id: player.id });
    }
  });
});

// broadcast authoritative state snapshot at fixed tick rate
setInterval(() => {
  if (players.size === 0) return;
  broadcast({ type: 'state', players: [...players.values()].map(publicPlayer) });
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`crossfire-arena listening on port ${PORT}`);
});
