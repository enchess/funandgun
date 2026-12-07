import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

/**
 * nawi.glb has no skeleton, so we build one at load time: the Mixamo skeleton from the animation file is
 * fitted onto the model and every vertex is weighted to its nearest bones (distance to the bone segments).
 * Good enough for a running bot; no Blender round-trip needed.
 */

const norm = (n) => n.replace(/[.\[\]:/]/g, '').replace(/^mixamorig/, '');

// bones that get skin weights (fingers are folded into the hand) and the bone each one points towards
const SEGMENTS = {
  Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head', Head: 'HeadTop_End',
  LeftShoulder: 'LeftArm', LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand', LeftHand: 'LeftHandMiddle1',
  RightShoulder: 'RightArm', RightArm: 'RightForeArm', RightForeArm: 'RightHand', RightHand: 'RightHandMiddle1',
  LeftUpLeg: 'LeftLeg', LeftLeg: 'LeftFoot', LeftFoot: 'LeftToeBase', LeftToeBase: 'LeftToe_End',
  RightUpLeg: 'RightLeg', RightLeg: 'RightFoot', RightFoot: 'RightToeBase', RightToeBase: 'RightToe_End',
};

function distToSegment(p, a, b, tmp) {
  tmp.copy(b).sub(a);
  const l2 = tmp.lengthSq();
  let t = l2 > 1e-12 ? p.clone().sub(a).dot(tmp) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return p.distanceTo(tmp.multiplyScalar(t).add(a));
}

/**
 * @param {THREE.Object3D} gltfScene  static nawi model
 * @param {THREE.Group} fbx           Mixamo FBX (skeleton + clip, no mesh)
 * @param {{height?:number, flip?:boolean}} opt
 */
export function buildNawi(gltfScene, fbx, { height = 1.6, flip = false, headMeshes = ['Object_8', 'Object_10'] } = {}) {
  const root = new THREE.Group();
  root.name = 'nawi';

  // ---- measure the static model ----
  gltfScene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltfScene);
  const k = height / (box.max.y - box.min.y);
  const base = new THREE.Matrix4()
    .makeRotationY(flip ? Math.PI : 0)
    .multiply(new THREE.Matrix4().makeScale(k, k, k));
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  // feet on y=0, centred on x/z
  base.premultiply(new THREE.Matrix4().makeTranslation(0, 0, 0));
  const fitBox = box.clone().applyMatrix4(base);
  const shift = new THREE.Matrix4().makeTranslation(-(fitBox.min.x + fitBox.max.x) / 2, -fitBox.min.y, -(fitBox.min.z + fitBox.max.z) / 2);

  // ---- fit the Mixamo skeleton ----
  const rig = fbx;
  rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0); rig.scale.set(1, 1, 1);
  rig.updateMatrixWorld(true);
  const bonesByName = new Map();
  const bones = [];
  rig.traverse((o) => { if (o.isBone) { bones.push(o); bonesByName.set(norm(o.name), o); } });
  const pos = (n) => new THREE.Vector3().setFromMatrixPosition(bonesByName.get(n).matrixWorld);
  const lowY = Math.min(...['LeftToe_End', 'RightToe_End', 'LeftFoot', 'RightFoot'].filter((n) => bonesByName.has(n)).map((n) => pos(n).y));
  const topY = pos('HeadTop_End').y;
  const s = height / (topY - lowY);
  rig.scale.setScalar(s);
  rig.position.set(0, -lowY * s, 0);
  root.add(rig);
  root.updateMatrixWorld(true);

  // ---- bake each static mesh into root space and weight it to the bones ----
  const seg = [];
  for (const [name, child] of Object.entries(SEGMENTS)) {
    if (!bonesByName.has(name) || !bonesByName.has(child)) continue;
    seg.push({ index: bones.indexOf(bonesByName.get(name)), a: pos(name), b: pos(child), name });
  }
  const headIdx = bones.indexOf(bonesByName.get('Head'));
  const skeleton = new THREE.Skeleton(bones);
  const tmp = new THREE.Vector3();
  const v = new THREE.Vector3();
  const meshes = [];
  gltfScene.traverse((o) => { if (o.isMesh) meshes.push(o); });

  for (const src of meshes) {
    const geo = src.geometry.clone();
    const m = new THREE.Matrix4().copy(shift).multiply(base).multiply(src.matrixWorld);
    geo.applyMatrix4(m);
    const pa = geo.attributes.position;
    const n = pa.count;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    const rigid = headMeshes.includes(src.name);
    const eps = height * 0.01;
    for (let i = 0; i < n; i++) {
      if (rigid) { si[i * 4] = headIdx; sw[i * 4] = 1; continue; }
      v.fromBufferAttribute(pa, i);
      const cand = seg.map((sg) => ({ index: sg.index, d: distToSegment(v, sg.a, sg.b, tmp) })).sort((x, y) => x.d - y.d).slice(0, 3);
      let sum = 0;
      const w = cand.map((c) => { const x = 1 / Math.pow(c.d + eps, 5); sum += x; return x; });
      for (let j = 0; j < 3; j++) { si[i * 4 + j] = cand[j].index; sw[i * 4 + j] = w[j] / sum; }
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    const sm = new THREE.SkinnedMesh(geo, src.material);
    sm.name = src.name;
    sm.frustumCulled = false;
    sm.castShadow = true;
    root.add(sm);
    meshes[meshes.indexOf(src)] = sm;
  }
  root.updateMatrixWorld(true);
  for (const sm of root.children) if (sm.isSkinnedMesh) sm.bind(skeleton, sm.matrixWorld);

  // ---- animation: keep the vertical bob, drop forward motion ----
  const clip = fbx.animations[0].clone();
  clip.name = 'nawi_run';
  for (const t of clip.tracks) {
    if (/Hips\.position$/.test(t.name)) {
      const a = t.values;
      for (let i = 0; i < a.length; i += 3) { a[i] = a[0]; a[i + 2] = a[2]; }
    }
  }
  root.userData.clip = clip;
  root.userData.height = height;
  return root;
}

/** A fresh, independently animated copy (one per bot instance). */
export function cloneNawi(nawi) {
  const c = cloneSkinned(nawi);
  c.userData.clip = nawi.userData.clip;
  c.userData.height = nawi.userData.height;
  return c;
}
