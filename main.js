import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { createWorld } from './world.js';
import { retargetMixamo, makeIdleClip, fixRigHierarchy } from './retarget.js';
import { Player } from './player.js';
import { GLTFSpecGlossPlugin } from './specGloss.js';
import { buildNawi } from './autoskin.js';
import { Net } from './net.js';
import { RemotePlayer, RemoteBot } from './actors.js';
import { resolveServerUrl, isTouch } from './config.js';
import { setupTouch } from './touch.js';
import { cleanName, BOT } from './shared.js';

const $ = (id) => document.getElementById(id);
const CHARACTER_HEIGHT = 1.8; // metres; the player GLB is scaled to this

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, isTouch ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 1500);
const world = createWorld(renderer, scene);
if (isTouch) world.sun.shadow.mapSize.set(1024, 1024); // lighter on phones
document.body.classList.toggle('touch', isTouch);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

function setProgress(f, text) {
  $('bar').firstElementChild.style.width = `${Math.round(f * 100)}%`;
  if (text) $('msg').textContent = text;
}
const load = (loader, url, label) =>
  new Promise((res, rej) => loader.load(url, res, undefined, (e) => rej(new Error(`${label}: ${e?.message || e}`))));

function toast(text, ms = 4000) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

async function init() {
  // ---------------- assets ----------------
  setProgress(0.05, 'Loading character…');
  const gltfLoader = new GLTFLoader();
  gltfLoader.register((parser) => new GLTFSpecGlossPlugin(parser));
  const gltf = await load(gltfLoader, './character.glb', 'character.glb');
  setProgress(0.4, 'Loading animations…');
  const fbx = new FBXLoader();
  const [runFbx, jumpFbx, nawiRunFbx, nawiGltf] = await Promise.all([
    load(fbx, './running.fbx', 'running.fbx'),
    load(fbx, './running_jump.fbx', 'running_jump.fbx'),
    load(fbx, './nawi_running.fbx', 'nawi_running.fbx'),
    load(new GLTFLoader(), './nawi.glb', 'nawi.glb'),
  ]);
  setProgress(0.8, 'Preparing characters…');
  await new Promise((r) => setTimeout(r, 30));

  // ---------------- local player ----------------
  const root = new THREE.Group();
  const model = gltf.scene;
  const SKIN = new Set(['MaleArms', 'MaleLegs', 'MaleFace', 'SkinShader', 'MaleGenitals']);
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.frustumCulled = false;
    for (const m of [].concat(o.material)) {
      // The Blender skin shader didn't survive export, so the skin materials are plain white: give them a skin tone.
      if (SKIN.has(m.name) && !m.map) { m.color.set('#c58f78'); m.roughness = 0.62; }
      if (m.name === 'MaleWhiteHair' || m.name === 'Eyelashes') { m.alphaTest = 0.4; m.transparent = false; }
    }
  });
  fixRigHierarchy(model);
  scene.add(root);
  const holder = new THREE.Group();
  holder.add(model);
  root.add(holder);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model, true);
  const size = box.getSize(new THREE.Vector3());
  const k = CHARACTER_HEIGHT / size.y;
  model.position.y = -box.min.y;
  holder.scale.setScalar(k);
  model.position.x = -(box.min.x + box.max.x) / 2;
  model.position.z = -(box.min.z + box.max.z) / 2;
  root.updateMatrixWorld(true);

  const run = retargetMixamo({ targetRoot: model, sourceRoot: runFbx, clip: runFbx.animations[0], name: 'run' });
  const jump = retargetMixamo({ targetRoot: model, sourceRoot: jumpFbx, clip: jumpFbx.animations[0], name: 'jump', removeJumpLift: true });
  const idle = makeIdleClip(model);
  const clips = { idle, run, jump };
  const player = new Player({ root, model, clips, camera, dom: renderer.domElement });
  root.visible = false; // hidden until you press Play
  if (isTouch) { setupTouch(player); $('keys').textContent = 'Left stick move · drag the screen to look · JUMP button'; }

  // ---------------- nawi (the bot) ----------------
  nawiGltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    for (const mat of [].concat(o.material)) mat.toneMapped = false; // unlit materials: keep the texture colours as authored
  });
  const nawi = buildNawi(nawiGltf.scene, nawiRunFbx, { height: 1.65, flip: true });

  // ---------------- networking ----------------
  const net = new Net(resolveServerUrl());
  const actors = new Map();   // 'p<id>' / 'b<id>' -> actor
  const labels = new Map();   // same keys -> DOM element
  let mode = 'menu';
  let ready = true;

  const makeLabel = (key, text, isBot) => {
    const d = document.createElement('div');
    d.className = 'tag' + (isBot ? ' bot' : '');
    d.textContent = text;
    $('tags').appendChild(d);
    labels.set(key, d);
  };
  const removeActor = (key) => {
    actors.get(key)?.dispose();
    actors.delete(key);
    labels.get(key)?.remove();
    labels.delete(key);
  };

  net.onSnap = (snap) => {
    if (!ready) return;
    const seen = new Set();
    for (const p of snap.players) {
      if (p.id === net.selfId) continue;
      const key = 'p' + p.id;
      seen.add(key);
      let a = actors.get(key);
      if (!a) {
        a = new RemotePlayer({ model, scale: k, clips });
        scene.add(a.group);
        actors.set(key, a);
        makeLabel(key, p.name, false);
      }
      a.setTarget(p.x, p.y, p.z, p.r, p.s);
    }
    for (const b of snap.bots) {
      const key = 'b' + b.id;
      seen.add(key);
      let a = actors.get(key);
      if (!a) {
        a = new RemoteBot({ nawi });
        scene.add(a.group);
        actors.set(key, a);
        makeLabel(key, 'Nawi', true);
      }
      a.setTarget(b.x, b.y, b.z, b.r, b.s);
    }
    for (const key of [...actors.keys()]) if (!seen.has(key)) removeActor(key);
    updateCount(snap.count);
  };

  let status = 'connecting';
  let lastCount = 0;
  function updateCount(n) {
    if (n !== undefined) lastCount = n;
    const txt = net.online ? `Online · ${lastCount} player${lastCount === 1 ? '' : 's'}` : 'Solo mode (no server)';
    $('online').textContent = txt;
    const dot = net.online ? 'on' : status === 'connecting' ? 'wait' : 'off';
    $('status').className = dot;
    $('status').textContent =
      status === 'connecting' ? 'Connecting to server…'
      : net.online ? `Server online · ${lastCount} playing`
      : status === 'full' ? 'Server is full · playing solo'
      : 'No server reachable · you can still play solo with the bot';
  }
  net.onStatus = (s) => {
    status = s;
    if (s === 'lost') toast('Connection lost, continuing in solo mode');
    if (s === 'full') toast('Server is full, playing solo');
    if (s !== 'online') for (const key of [...actors.keys()]) if (key.startsWith('p')) removeActor(key);
    updateCount();
  };
  net.connect().then(() => updateCount());
  updateCount();

  // ---------------- menu / play ----------------
  try { $('name').value = localStorage.getItem('runner-name') || ''; } catch { /* storage blocked */ }
  const menuPos = new THREE.Vector3(), menuTarget = new THREE.Vector3();
  const menuPose = (t) => {
    const a = t * 0.06;
    const cx = Math.sin(a) * 10, cz = Math.cos(a) * 10;
    menuPos.set(cx, 26, cz + 0.001);
    menuTarget.set(cx, 0, cz - 1.5); // looking (almost) straight down
  };
  let menuT = 0;
  let transition = null;
  let playTime = 0;

  async function onPlay() {
    if (mode !== 'menu') return;
    $('play').disabled = true;
    await Promise.race([net.connecting, new Promise((r) => setTimeout(r, 4000))]);
    const name = cleanName($('name').value) || `Player${Math.floor(100 + Math.random() * 900)}`;
    try { localStorage.setItem('runner-name', name); } catch { /* ignore */ }
    net.join(name);
    // spawn near the middle, but not on top of Nawi
    const bots = [...actors].filter(([k]) => k[0] === 'b').map(([, b]) => b.group.position);
    let sx = 0, sz = 0;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 6;
      sx = Math.sin(a) * r; sz = Math.cos(a) * r;
      if (bots.every((p) => Math.hypot(p.x - sx, p.z - sz) > 14)) break;
    }
    player.spawn(sx, sz);
    root.visible = true;
    playTime = 0;
    mode = 'playing';
    transition = { t: 0, fromPos: camera.position.clone(), fromTarget: menuTarget.clone() };
    player.manageCamera = false;
    document.body.classList.add('playing');
    if (isTouch) document.documentElement.requestFullscreen?.().catch(() => {});
    else renderer.domElement.requestPointerLock?.();
  }

  /** Nawi got you: back to the main menu */
  function caught() {
    if (mode !== 'playing') return;
    mode = 'menu';
    net.leave();
    player.keys.clear();
    player.touchMove = null;
    player.touchJump = false;
    document.exitPointerLock?.();
    root.visible = false;
    document.body.classList.remove('playing');
    player.cameraPose(tmpPos, tmpTarget);
    transition = { t: 0, fromPos: camera.position.clone(), fromTarget: tmpTarget.clone() };
    $('play').disabled = false;
    toast('Nawi caught you!');
  }
  $('play').addEventListener('click', onPlay);
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') onPlay(); });

  // ---------------- debug / test hook ----------------
  window.__game = { THREE, scene, camera, renderer, root, model, player, clips, net, actors, nawi, world, onPlay, caught,
    get mode() { return mode; } };

  setProgress(1, 'Ready');
  $('loading').classList.add('done');
  $('play').disabled = false;
  setTimeout(() => ($('loading').style.display = 'none'), 600);

  // ---------------- main loop ----------------
  const tmpPos = new THREE.Vector3(), tmpTarget = new THREE.Vector3(), look = new THREE.Vector3(), v = new THREE.Vector3();
  const ease = (x) => x * x * (3 - 2 * x);
  let frames = 0, acc = 0;
  const timer = new THREE.Timer();
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = timer.getDelta();

    if (mode === 'playing') {
      playTime += dt;
      player.update(dt);
      net.sendState({ x: root.position.x, y: root.position.y, z: root.position.z, r: player.facing, s: player.netState });
    }
    net.tick(dt);
    for (const a of actors.values()) a.update(Math.min(dt, 0.1));

    // Nawi touches you (after 2.5 s of spawn protection). She can't jump, so jumping over her is safe.
    if (mode === 'playing' && playTime > 2.5 && root.position.y < BOT.catchHeight) {
      for (const [key, a] of actors) {
        if (key[0] === 'b' && Math.hypot(a.group.position.x - root.position.x, a.group.position.z - root.position.z) < BOT.catchRadius) { caught(); break; }
      }
    }

    // camera
    if (mode === 'menu') {
      menuT += dt;
      menuPose(menuT);
      if (transition) { // glide back up to the menu view
        transition.t += dt / 1.2;
        const e = ease(Math.min(1, transition.t));
        camera.position.lerpVectors(transition.fromPos, menuPos, e);
        look.lerpVectors(transition.fromTarget, menuTarget, e);
        camera.lookAt(look);
        if (transition.t >= 1) transition = null;
      } else {
        camera.position.copy(menuPos);
        camera.lookAt(menuTarget);
      }
      world.follow(menuTarget);
    } else {
      if (transition) {
        transition.t += dt / 1.3;
        player.cameraPose(tmpPos, tmpTarget);
        const e = ease(Math.min(1, transition.t));
        camera.position.lerpVectors(transition.fromPos, tmpPos, e);
        look.lerpVectors(transition.fromTarget, tmpTarget, e);
        camera.lookAt(look);
        if (transition.t >= 1) { transition = null; player.manageCamera = true; }
      }
      world.follow(root.position);
    }

    // name tags
    for (const [key, el] of labels) {
      const a = actors.get(key);
      if (!a || mode !== 'playing') { el.style.display = 'none'; continue; }
      v.copy(a.group.position); v.y += a.height + 0.25;
      const dist = v.distanceTo(camera.position);
      v.project(camera);
      if (v.z > 1 || dist > 70) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)`;
    }

    renderer.render(scene, camera);
    acc += dt; frames++;
    if (acc > 0.5) { $('fps').textContent = `${Math.round(frames / acc)} fps`; acc = 0; frames = 0; }
  });
}

init().catch((e) => {
  console.error(e);
  $('msg').textContent = 'Failed to load';
  $('err').textContent = String(e.message || e);
});
