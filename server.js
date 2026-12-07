// One server for everything: serves the game files over HTTP and runs the multiplayer world over WebSocket (/ws).
//   npm install && npm start     ->  http://localhost:8080
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { WORLD_HALF, NET, BOT, STATE, makeBot, stepBot, cleanName } from './shared.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const BOT_COUNT = Math.max(0, Math.min(5, Number(process.env.BOTS ?? 1)));
const NEVER = new Set(['server.js', 'package.json', 'package-lock.json']); // never served

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.css': 'text/css', '.glb': 'model/gltf-binary', '.fbx': 'application/octet-stream', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

// ---------- static files ----------
const httpServer = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    const ext0 = path.extname(rel).toLowerCase();
    if (rel.includes('/') || NEVER.has(rel) || !MIME[ext0]) { res.writeHead(404).end('Not found'); return; } // flat folder, known file types only
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404).end('Not found'); return; }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      fs.createReadStream(file).pipe(res);
    });
  } catch {
    res.writeHead(400).end('Bad request');
  }
});

// ---------- game world ----------
const clients = new Set();
let nextId = 1;
const bots = Array.from({ length: BOT_COUNT }, (_, i) => makeBot(`bot${i + 1}`, BOT.spawn.x + i * 3, BOT.spawn.z));
const r2 = (n) => Math.round(n * 100) / 100;
const num = (v, lim) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : null);

const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 512 });

function send(c, msg) {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg));
}

wss.on('connection', (ws) => {
  const c = { id: String(nextId++), ws, name: '', joined: false, hasPos: false, x: 0, y: 0, z: 0, r: 0, s: 0, alive: true, lastState: 0 };
  clients.add(c);
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => clients.delete(c));
  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join' && !c.joined) {
      const joined = [...clients].filter((o) => o.joined).length;
      if (joined >= NET.maxPlayers) { send(c, { t: 'full' }); return; }
      c.joined = true;
      c.name = cleanName(m.name) || `Player${c.id}`;
    } else if (m.t === 'leave') {
      c.joined = false;
      c.hasPos = false;
    } else if (m.t === 'state' && c.joined) {
      const now = Date.now();
      if (now - c.lastState < 30) return; // rate limit
      const x = num(m.x, WORLD_HALF), y = num(m.y, 200), z = num(m.z, WORLD_HALF), r = num(m.r, 10);
      if (x === null || y === null || z === null || r === null) return;
      c.lastState = now;
      c.x = x; c.y = y; c.z = z; c.r = r;
      c.s = m.s === STATE.RUN || m.s === STATE.JUMP ? m.s : STATE.IDLE;
      c.hasPos = true;
    }
  });
  send(c, { t: 'welcome', id: c.id });
});

function broadcast() {
  if (clients.size === 0) return;
  const players = [...clients].filter((c) => c.joined && c.hasPos);
  const msg = JSON.stringify({
    t: 'snap',
    n: players.length,
    p: players.map((c) => [c.id, c.name, r2(c.x), r2(c.y), r2(c.z), r2(c.r), c.s]),
    b: bots.map((b) => [b.id, r2(b.x), r2(b.y), r2(b.z), r2(b.r), b.s]),
  });
  for (const c of clients) {
    if (c.ws.readyState === 1 && c.ws.bufferedAmount < 65536) c.ws.send(msg);
  }
}

let last = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const targets = [...clients].filter((c) => c.joined && c.hasPos).map((c) => ({ id: c.id, x: c.x, z: c.z }));
  for (const b of bots) stepBot(b, targets, dt);
  acc += dt;
  if (acc >= 1 / NET.snapHz) { acc = 0; broadcast(); }
}, 1000 / 30);

// drop dead connections
setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); clients.delete(c); continue; }
    c.alive = false;
    try { c.ws.ping(); } catch { /* ignore */ }
  }
}, 20000);

httpServer.listen(PORT, () => console.log(`Baseplate Runner server: http://localhost:${PORT}  (bots: ${BOT_COUNT})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { wss.close(); httpServer.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500); });
