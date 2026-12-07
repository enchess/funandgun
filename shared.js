// Constants and logic shared by the browser client and the Node server (no browser/three.js imports here!).

export const WORLD_HALF = 1000; // baseplate is 2000 x 2000 metres

export const STATE = { IDLE: 0, RUN: 1, JUMP: 2 };

export const NET = {
  stateHz: 15,        // how often a client sends its position
  snapHz: 15,         // how often the server broadcasts the world
  maxPlayers: 32,
  maxName: 16,
};

export const BOT = {
  name: 'Nawi',
  speed: 4.4,         // m/s (players run at 5.6, so you can escape)
  stopDistance: 0.6,  // she runs right up to her target
  catchRadius: 0.9,   // closer than this (and not jumping over her) = caught -> back to the menu
  catchHeight: 1.0,   // she can't jump: if your feet are higher than this you are safe
  switchRatio: 0.8,   // only switch target if another player is this much closer
  spawn: { x: 14, z: 14 },
};

export function cleanName(s) {
  return String(s ?? '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, NET.maxName);
}

export function makeBot(id, x = BOT.spawn.x, z = BOT.spawn.z) {
  return { id, x, y: 0, z, r: 0, s: STATE.IDLE, targetId: null };
}

/** Chase the nearest target. targets: [{id, x, z}] */
export function stepBot(bot, targets, dt) {
  let best = null, bd = Infinity, cur = null, cd = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - bot.x, t.z - bot.z);
    if (d < bd) { bd = d; best = t; }
    if (t.id === bot.targetId) { cur = t; cd = d; }
  }
  // stick with the current target unless another one is clearly closer (avoids flip-flopping)
  if (cur && best !== cur && !(bd < cd * BOT.switchRatio)) { best = cur; bd = cd; }
  bot.targetId = best ? best.id : null;
  if (!best) { bot.s = STATE.IDLE; return; }

  const dx = best.x - bot.x, dz = best.z - bot.z;
  bot.r = Math.atan2(dx, dz);
  if (bd <= BOT.stopDistance) { bot.s = STATE.IDLE; return; }
  const step = Math.min(BOT.speed * dt, bd - BOT.stopDistance);
  bot.x = Math.max(-WORLD_HALF + 1, Math.min(WORLD_HALF - 1, bot.x + (dx / bd) * step));
  bot.z = Math.max(-WORLD_HALF + 1, Math.min(WORLD_HALF - 1, bot.z + (dz / bd) * step));
  bot.s = STATE.RUN;
}
