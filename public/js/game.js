import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';

// ---------- dom ----------

const canvas = document.getElementById('game-canvas');
const loginScreen = document.getElementById('login-screen');
const nameInput = document.getElementById('name-input');
const joinBtn = document.getElementById('join-btn');
const loginError = document.getElementById('login-error');
const deathScreen = document.getElementById('death-screen');
const deathSub = document.getElementById('death-sub');
const reconnectHint = document.getElementById('reconnect-hint');
const hud = document.getElementById('hud');
const crosshair = document.getElementById('crosshair');
const healthFill = document.getElementById('health-bar-fill');
const killfeed = document.getElementById('killfeed');
const nametagLayer = document.getElementById('nametag-layer');
const scoreboard = document.getElementById('scoreboard');
const scoreboardBody = document.getElementById('scoreboard-body');
const mobileWarning = document.getElementById('mobile-warning');
const sensSlider = document.getElementById('sens-slider');
const sensValueLabel = document.getElementById('sens-value');
const sensToast = document.getElementById('sens-toast');
const pauseScreen = document.getElementById('pause-screen');
const pauseSensSlider = document.getElementById('pause-sens-slider');
const pauseSensValueLabel = document.getElementById('pause-sens-value');
const resumeBtn = document.getElementById('resume-btn');
const pingDisplay = document.getElementById('ping-display');

// ---------- sensitivity (persisted) ----------

const SENS_MIN = 0.2;
const SENS_MAX = 3;
let sensitivity = parseFloat(localStorage.getItem('cf_sensitivity')) || 1.0;
sensitivity = Math.min(SENS_MAX, Math.max(SENS_MIN, sensitivity));
sensSlider.value = String(sensitivity);
sensValueLabel.value = sensitivity.toFixed(2);
pauseSensSlider.value = String(sensitivity);
pauseSensValueLabel.value = sensitivity.toFixed(2);

function setSensitivity(value) {
  if (!Number.isFinite(value)) return;
  sensitivity = Math.min(SENS_MAX, Math.max(SENS_MIN, Math.round(value * 100) / 100));
  controls.pointerSpeed = sensitivity;
  sensSlider.value = String(sensitivity);
  sensValueLabel.value = sensitivity.toFixed(2);
  pauseSensSlider.value = String(sensitivity);
  pauseSensValueLabel.value = sensitivity.toFixed(2);
  localStorage.setItem('cf_sensitivity', String(sensitivity));
}

let sensToastTimer = null;
function flashSensToast() {
  sensToast.textContent = `Sensitivity: ${sensitivity.toFixed(2)}`;
  sensToast.classList.add('show');
  clearTimeout(sensToastTimer);
  sensToastTimer = setTimeout(() => sensToast.classList.remove('show'), 1200);
}

sensSlider.addEventListener('input', () => setSensitivity(parseFloat(sensSlider.value)));
pauseSensSlider.addEventListener('input', () => setSensitivity(parseFloat(pauseSensSlider.value)));
sensValueLabel.addEventListener('change', () => setSensitivity(parseFloat(sensValueLabel.value)));
pauseSensValueLabel.addEventListener('change', () => setSensitivity(parseFloat(pauseSensValueLabel.value)));
resumeBtn.addEventListener('click', () => controls.lock());

const isTouch = navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;
if (isTouch) {
  mobileWarning.style.display = 'flex';
  loginScreen.classList.add('hidden');
}

// ---------- three.js setup ----------

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f14);
scene.fog = new THREE.Fog(0x0b0f14, 25, 95);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

scene.add(new THREE.HemisphereLight(0x8899aa, 0x11151b, 1.1));
const sun = new THREE.DirectionalLight(0xffe8d0, 0.9);
sun.position.set(40, 60, 20);
scene.add(sun);

// gun viewmodel
const gun = new THREE.Group();
const gunBody = new THREE.Mesh(
  new THREE.BoxGeometry(0.12, 0.12, 0.5),
  new THREE.MeshStandardMaterial({ color: 0x1b1f26 })
);
gunBody.position.set(0.22, -0.22, -0.5);
gun.add(gunBody);
camera.add(gun);
scene.add(camera);

const controls = new PointerLockControls(camera, document.body);
controls.pointerSpeed = sensitivity;

// ---------- collision helpers ----------

let walls = [];
const PLAYER_RADIUS = 0.4;

function collides(x, z) {
  for (const w of walls) {
    const halfW = w.w / 2 + PLAYER_RADIUS;
    const halfD = w.d / 2 + PLAYER_RADIUS;
    if (x > w.x - halfW && x < w.x + halfW && z > w.z - halfD && z < w.z + halfD) {
      return true;
    }
  }
  return false;
}

function buildWorld(map) {
  walls = map.walls;

  const floorGeo = new THREE.PlaneGeometry(map.size.width, map.size.depth);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x161b22 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const grid = new THREE.GridHelper(map.size.width, map.size.width / 2, 0x2a3441, 0x1c222b);
  grid.position.y = 0.01;
  scene.add(grid);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x2a3038 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x3d4657 });

  for (const w of map.walls) {
    const geo = new THREE.BoxGeometry(w.w, w.h, w.d);
    const mesh = new THREE.Mesh(geo, wallMat);
    mesh.position.set(w.x, w.h / 2, w.z);
    scene.add(mesh);

    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
    edges.position.copy(mesh.position);
    scene.add(edges);
  }
}

// ---------- remote players ----------

const remotePlayers = new Map(); // id -> { mesh, nameEl, target: {x,y,z,rotY} }

function colorForName(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return new THREE.Color().setHSL((hash % 360) / 360, 0.65, 0.55);
}

function addRemotePlayer(p) {
  const geo = new THREE.CapsuleGeometry(0.4, 1.1, 4, 8);
  const mat = new THREE.MeshStandardMaterial({ color: colorForName(p.name) });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(p.pos.x, p.pos.y - 0.3, p.pos.z);
  scene.add(mesh);

  const nameEl = document.createElement('div');
  nameEl.className = 'nametag';
  nameEl.textContent = p.name;
  nametagLayer.appendChild(nameEl);

  remotePlayers.set(p.id, {
    mesh,
    nameEl,
    target: { x: p.pos.x, y: p.pos.y, z: p.pos.z, rotY: p.rotY },
    alive: p.alive,
  });
}

function removeRemotePlayer(id) {
  const rp = remotePlayers.get(id);
  if (!rp) return;
  scene.remove(rp.mesh);
  rp.nameEl.remove();
  remotePlayers.delete(id);
}

// ---------- networking ----------

let ws = null;
let myId = null;
let alive = true;
let latestState = [];
let myName = '';

function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'join', name }));
  });

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    handleMessage(msg);
  });

  ws.addEventListener('close', () => {
    reconnectHint.textContent = 'Connection lost — refresh to rejoin';
    reconnectHint.classList.remove('hidden');
  });
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'welcome': {
      myId = msg.id;
      buildWorld(msg.map);
      const me = msg.players.find((p) => p.id === myId);
      if (me) camera.position.set(me.pos.x, me.pos.y, me.pos.z);
      for (const p of msg.players) {
        if (p.id !== myId) addRemotePlayer(p);
      }
      startGame();
      break;
    }
    case 'playerJoined': {
      if (msg.player.id !== myId) addRemotePlayer(msg.player);
      break;
    }
    case 'playerLeft': {
      removeRemotePlayer(msg.id);
      break;
    }
    case 'state': {
      latestState = msg.players;
      for (const p of msg.players) {
        if (p.id === myId) continue;
        const rp = remotePlayers.get(p.id);
        if (rp) {
          rp.target.x = p.pos.x;
          rp.target.y = p.pos.y;
          rp.target.z = p.pos.z;
          rp.target.rotY = p.rotY;
          rp.alive = p.alive;
        }
      }
      break;
    }
    case 'shotFired': {
      spawnTracer(msg.origin, msg.dir, msg.hit != null);
      if (msg.shooterId === myId && msg.hit) {
        flashCrosshair();
        playHitmarker();
      }
      const dist = Math.hypot(
        msg.origin.x - camera.position.x,
        msg.origin.y - camera.position.y,
        msg.origin.z - camera.position.z
      );
      playGunshot(Math.max(0.12, 1 - dist / 55));
      break;
    }
    case 'damaged': {
      if (msg.targetId === myId) {
        setHealth(msg.health);
      }
      break;
    }
    case 'killed': {
      addKillfeed(msg.shooterName, msg.targetName);
      if (msg.targetId === myId) {
        onDeath(msg.shooterName);
      }
      break;
    }
    case 'respawn': {
      if (msg.id === myId) {
        onRespawn(msg.pos);
      }
      break;
    }
    case 'pong': {
      const rtt = Math.round(performance.now() - msg.t);
      pingDisplay.textContent = `${rtt} ms`;
      send({ type: 'reportPing', ping: rtt });
      break;
    }
  }
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

let pingTimer = null;
function startPing() {
  if (pingTimer) return;
  pingTimer = setInterval(() => send({ type: 'ping', t: performance.now() }), 2000);
  send({ type: 'ping', t: performance.now() });
}

// ---------- audio (procedurally generated, no sound files) ----------

let audioCtx = null;
function initAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
}

function playGunshot(volume = 1) {
  if (!audioCtx) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const now = audioCtx.currentTime;
  const masterGain = audioCtx.createGain();
  masterGain.gain.value = Math.max(0, Math.min(1, volume));
  masterGain.connect(audioCtx.destination);

  // noise burst — the sharp "crack"
  const noiseDuration = 0.15;
  const bufferSize = Math.floor(audioCtx.sampleRate * noiseDuration);
  const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.2));
  }
  const noise = audioCtx.createBufferSource();
  noise.buffer = buffer;
  const noiseFilter = audioCtx.createBiquadFilter();
  noiseFilter.type = 'highpass';
  noiseFilter.frequency.value = 900;
  const noiseGain = audioCtx.createGain();
  noiseGain.gain.setValueAtTime(0.9, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + noiseDuration);
  noise.connect(noiseFilter).connect(noiseGain).connect(masterGain);
  noise.start(now);
  noise.stop(now + noiseDuration);

  // low descending punch
  const osc = audioCtx.createOscillator();
  osc.type = 'square';
  osc.frequency.setValueAtTime(160, now);
  osc.frequency.exponentialRampToValueAtTime(45, now + 0.1);
  const oscGain = audioCtx.createGain();
  oscGain.gain.setValueAtTime(0.7, now);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
  osc.connect(oscGain).connect(masterGain);
  osc.start(now);
  osc.stop(now + 0.14);
}

function playHitmarker() {
  if (!audioCtx) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const now = audioCtx.currentTime;
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.35, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
  gain.connect(audioCtx.destination);

  const osc = audioCtx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1800, now);
  osc.frequency.exponentialRampToValueAtTime(2600, now + 0.05);
  osc.connect(gain);
  osc.start(now);
  osc.stop(now + 0.08);
}

// ---------- gameplay ----------

let health = 100;
function setHealth(h) {
  health = h;
  healthFill.style.width = `${Math.max(0, h)}%`;
  healthFill.style.background = h > 35 ? 'var(--health)' : 'var(--health-low)';
}

function flashCrosshair() {
  crosshair.classList.add('hit-flash');
  setTimeout(() => crosshair.classList.remove('hit-flash'), 150);
}

function addKillfeed(shooter, target) {
  const el = document.createElement('div');
  el.className = 'kill-entry';
  el.innerHTML = `<span class="killer">${escapeHtml(shooter)}</span> eliminated ${escapeHtml(target)}`;
  killfeed.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function onDeath(killerName) {
  alive = false;
  controls.unlock();
  deathSub.textContent = `Killed by ${killerName} — respawning...`;
  deathScreen.classList.remove('hidden');
  gun.visible = false;
}

function onRespawn(pos) {
  alive = true;
  setHealth(100);
  camera.position.set(pos.x, pos.y, pos.z);
  deathScreen.classList.add('hidden');
  gun.visible = true;
  pauseScreen.classList.remove('hidden');
}

const tracers = [];
function spawnTracer(origin, dir, isHit) {
  const points = [
    new THREE.Vector3(origin.x, origin.y, origin.z),
    new THREE.Vector3(origin.x + dir.x * 40, origin.y + dir.y * 40, origin.z + dir.z * 40),
  ];
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  const mat = new THREE.LineBasicMaterial({ color: isHit ? 0xff4d2e : 0xffe8b0, transparent: true, opacity: 0.9 });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  tracers.push({ line, expires: performance.now() + 90 });
}

function updateTracers() {
  const now = performance.now();
  for (let i = tracers.length - 1; i >= 0; i--) {
    if (now > tracers[i].expires) {
      scene.remove(tracers[i].line);
      tracers.splice(i, 1);
    }
  }
}

// ---------- input ----------

const keys = new Set();
window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.code === 'Tab') {
    e.preventDefault();
    scoreboard.classList.remove('hidden');
  }
  if (e.code === 'BracketLeft') {
    setSensitivity(sensitivity - 0.1);
    flashSensToast();
  }
  if (e.code === 'BracketRight') {
    setSensitivity(sensitivity + 0.1);
    flashSensToast();
  }
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'Tab') scoreboard.classList.add('hidden');
});

canvas.addEventListener('click', () => {
  if (myId && !controls.isLocked) controls.lock();
});

controls.addEventListener('lock', () => {
  reconnectHint.classList.add('hidden');
  pauseScreen.classList.add('hidden');
});
controls.addEventListener('unlock', () => {
  if (myId && alive) pauseScreen.classList.remove('hidden');
});

let lastShot = 0;
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !controls.isLocked || !alive) return;
  const now = performance.now();
  if (now - lastShot < 150) return;
  lastShot = now;

  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  send({
    type: 'shoot',
    origin: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
    dir: { x: dir.x, y: dir.y, z: dir.z },
  });
});

const MOVE_SPEED = 6;
const forward = new THREE.Vector3();
const right = new THREE.Vector3();

function updateMovement(dt) {
  if (!controls.isLocked || !alive) return;

  camera.getWorldDirection(forward);
  forward.y = 0;
  forward.normalize();
  right.set(-forward.z, 0, forward.x);

  let dx = 0, dz = 0;
  if (keys.has('KeyW')) { dx += forward.x; dz += forward.z; }
  if (keys.has('KeyS')) { dx -= forward.x; dz -= forward.z; }
  if (keys.has('KeyD')) { dx += right.x; dz += right.z; }
  if (keys.has('KeyA')) { dx -= right.x; dz -= right.z; }

  const len = Math.hypot(dx, dz);
  if (len > 0) {
    dx = (dx / len) * MOVE_SPEED * dt;
    dz = (dz / len) * MOVE_SPEED * dt;

    const nx = camera.position.x + dx;
    const nz = camera.position.z + dz;
    if (!collides(nx, camera.position.z)) camera.position.x = nx;
    if (!collides(camera.position.x, nz)) camera.position.z = nz;
  }

  send({
    type: 'input',
    pos: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
    rotY: camera.rotation.y,
  });
}

// ---------- nametags & scoreboard ----------

const projected = new THREE.Vector3();
function updateNametags() {
  for (const rp of remotePlayers.values()) {
    rp.mesh.position.lerp(new THREE.Vector3(rp.target.x, rp.target.y - 0.3, rp.target.z), 0.35);

    projected.set(rp.target.x, rp.target.y + 0.35, rp.target.z);
    projected.project(camera);

    const behind = projected.z > 1;
    if (behind || !rp.alive) {
      rp.nameEl.style.display = 'none';
      continue;
    }
    rp.nameEl.style.display = 'block';
    rp.nameEl.style.left = `${(projected.x * 0.5 + 0.5) * window.innerWidth}px`;
    rp.nameEl.style.top = `${(-projected.y * 0.5 + 0.5) * window.innerHeight}px`;
  }
}

function updateScoreboard() {
  if (scoreboard.classList.contains('hidden')) return;
  const rows = [...latestState]
    .sort((a, b) => b.kills - a.kills)
    .map((p) => `<tr class="${p.id === myId ? 'me' : ''}"><td>${escapeHtml(p.name)}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${p.ping ?? 0} ms</td></tr>`)
    .join('');
  scoreboardBody.innerHTML = rows;
}

// ---------- game loop ----------

let started = false;
function startGame() {
  loginScreen.classList.add('hidden');
  hud.classList.remove('hidden');
  pauseScreen.classList.remove('hidden');
  setHealth(100);
  startPing();
  if (!started) {
    started = true;
    animate();
  }
}

let lastTime = performance.now();
function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;

  updateMovement(dt);
  updateTracers();
  updateNametags();
  updateScoreboard();

  renderer.render(scene, camera);
}

// ---------- join flow ----------

function tryJoin() {
  const name = nameInput.value.trim();
  if (!name) {
    loginError.textContent = 'Enter a callsign first.';
    return;
  }
  myName = name;
  loginError.textContent = '';
  initAudio();
  connect(name);
}

joinBtn.addEventListener('click', tryJoin);
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') tryJoin();
});
