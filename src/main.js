import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { createWorld } from './world.js';
import { retargetMixamo, makeIdleClip, fixRigHierarchy } from './retarget.js';
import { Player, CONFIG } from './player.js';
import { GLTFSpecGlossPlugin } from './specGloss.js';

const $ = (id) => document.getElementById(id);
const CHARACTER_HEIGHT = 1.8; // metres; the GLB is scaled to this

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 1500);
const world = createWorld(renderer, scene);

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

async function init() {
  setProgress(0.05, 'Loading character…');
  const gltfLoader = new GLTFLoader();
  gltfLoader.register((parser) => new GLTFSpecGlossPlugin(parser));
  const gltf = await load(gltfLoader, './assets/character.glb', 'character.glb');
  setProgress(0.5, 'Loading animations…');
  const fbx = new FBXLoader();
  const [runFbx, jumpFbx] = await Promise.all([
    load(fbx, './assets/running.fbx', 'running.fbx'),
    load(fbx, './assets/running_jump.fbx', 'running_jump.fbx'),
  ]);
  setProgress(0.8, 'Retargeting animations…');
  await new Promise((r) => setTimeout(r, 30)); // let the progress bar paint

  // --- place the character: feet on y=0, scaled to CHARACTER_HEIGHT ---
  const root = new THREE.Group();           // moved + rotated by the player controller
  const model = gltf.scene;
  const SKIN = new Set(['MaleArms', 'MaleLegs', 'MaleFace', 'SkinShader', 'MaleGenitals']);
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.frustumCulled = false; // skinned bounds don't follow the animation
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

  // --- animations ---
  const run = retargetMixamo({ targetRoot: model, sourceRoot: runFbx, clip: runFbx.animations[0], name: 'run' });
  const jump = retargetMixamo({ targetRoot: model, sourceRoot: jumpFbx, clip: jumpFbx.animations[0], name: 'jump', removeJumpLift: true });
  const idle = makeIdleClip(model);

  const player = new Player({ root, model, clips: { idle, run, jump }, camera, dom: renderer.domElement });
  window.__game = { THREE, world, scene, camera, renderer, root, model, player, clips: { idle, run, jump }, CONFIG, runFbx, jumpFbx, box, k };

  setProgress(1, 'Ready');
  $('loading').classList.add('done');
  setTimeout(() => ($('loading').style.display = 'none'), 600);

  let frames = 0, acc = 0;
  const timer = new THREE.Timer();
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = timer.getDelta();
    player.update(dt);
    world.follow(root.position);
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
