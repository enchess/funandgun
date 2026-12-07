import { makeBot, stepBot, BOT, NET } from './shared.js';

const r2 = (n) => Math.round(n * 100) / 100;

/** Solo mode: the same bot logic as the server, run locally. */
class LocalServer {
  constructor() {
    this.bot = makeBot('bot1');
    this.joined = false;
    this.acc = 0;
  }
  step(dt, self) {
    const targets = this.joined && self ? [{ id: 'me', x: self.x, z: self.z }] : [];
    stepBot(this.bot, targets, dt);
    this.acc += dt;
    if (this.acc < 1 / NET.snapHz) return null;
    this.acc = 0;
    const b = this.bot;
    return { players: [], bots: [{ id: b.id, x: b.x, y: b.y, z: b.z, r: b.r, s: b.s }], count: this.joined ? 1 : 0 };
  }
}

/**
 * Connects to the game server (WebSocket). If that fails, or the connection drops, it switches to solo mode,
 * so the rest of the game doesn't care which one it is.
 */
export class Net {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.online = false;
    this.selfId = null;
    this.joined = false;
    this.selfState = null;
    this.local = new LocalServer();
    this.onSnap = () => {};
    this.onStatus = () => {};
    this._sendT = 0;
    this.connecting = null;
  }

  connect(timeoutMs = 3500) {
    if (!this.url) { this._goOffline('nourl'); return Promise.resolve(false); }
    this.connecting = new Promise((resolve) => {
      let settled = false;
      const fail = () => { if (settled) return; settled = true; try { ws.close(); } catch { /* ignore */ } this._goOffline('failed'); resolve(false); };
      let ws;
      try { ws = new WebSocket(this.url); } catch { fail(); return; }
      const timer = setTimeout(fail, timeoutMs);
      ws.onopen = () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        this.ws = ws; this.online = true;
        this.onStatus('online');
        if (this.joined) this._send({ t: 'join', name: this.name });
        resolve(true);
      };
      ws.onmessage = (e) => this._onMessage(e.data);
      ws.onerror = () => { if (!settled) { clearTimeout(timer); fail(); } };
      ws.onclose = () => {
        if (!settled) { clearTimeout(timer); fail(); return; }
        if (this.online) { this.online = false; this._goOffline('lost'); }
      };
    });
    return this.connecting;
  }

  _goOffline(why) {
    this.online = false;
    this.selfId = null;
    this.local.joined = this.joined;
    this.onStatus(why === 'lost' ? 'lost' : 'offline');
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  _onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'welcome') this.selfId = m.id;
    else if (m.t === 'full') { this.onStatus('full'); try { this.ws.close(); } catch { /* ignore */ } }
    else if (m.t === 'snap') {
      this.onSnap({
        count: m.n,
        players: m.p.map((a) => ({ id: a[0], name: a[1], x: a[2], y: a[3], z: a[4], r: a[5], s: a[6] })),
        bots: m.b.map((a) => ({ id: a[0], x: a[1], y: a[2], z: a[3], r: a[4], s: a[5] })),
      });
    }
  }

  join(name) {
    this.joined = true;
    this.name = name;
    if (this.online) this._send({ t: 'join', name });
    else this.local.joined = true;
  }

  /** back to the menu: stop being a player (the bot stops chasing you) */
  leave() {
    this.joined = false;
    this.selfState = null;
    this.local.joined = false;
    if (this.online) this._send({ t: 'leave' });
  }

  /** call every frame while playing; sends at most NET.stateHz times per second */
  sendState(st) {
    this.selfState = st;
    if (!this.online || !this.joined) return;
    const now = performance.now();
    if (now - this._sendT < 1000 / NET.stateHz) return;
    this._sendT = now;
    this._send({ t: 'state', x: r2(st.x), y: r2(st.y), z: r2(st.z), r: r2(st.r), s: st.s });
  }

  /** call every frame; advances the solo-mode world */
  tick(dt) {
    if (this.online) return;
    const snap = this.local.step(dt, this.selfState);
    if (snap) this.onSnap(snap);
  }
}

export { BOT };
