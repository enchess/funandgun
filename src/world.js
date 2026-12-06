import * as THREE from 'three';

export const WORLD_HALF = 1000; // baseplate is 2000 x 2000 metres

function makeGridTexture(renderer) {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#6f7f8f';
  g.fillRect(0, 0, size, size);
  // fine 1m grid
  g.strokeStyle = 'rgba(255,255,255,0.10)';
  g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const p = (i / 4) * size;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, size); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(size, p); g.stroke();
  }
  // bolder 4m tile edge
  g.strokeStyle = 'rgba(20,30,45,0.55)';
  g.lineWidth = 4;
  g.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set((WORLD_HALF * 2) / 4, (WORLD_HALF * 2) / 4); // one tile = 4m
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

function makeSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color('#4f8fe0') },
      horizon: { value: new THREE.Color('#cfe3f5') },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; varying vec3 vDir;
      void main(){ float h = clamp(vDir.y, 0.0, 1.0); gl_FragColor = vec4(mix(horizon, top, pow(h, 0.6)), 1.0); }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), mat);
  mesh.renderOrder = -1;
  return mesh;
}

export function createWorld(renderer, scene) {
  scene.background = new THREE.Color('#cfe3f5');
  scene.fog = new THREE.Fog('#cfe3f5', 80, 450);

  const sky = makeSky();
  scene.add(sky);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_HALF * 2, WORLD_HALF * 2),
    new THREE.MeshStandardMaterial({ map: makeGridTexture(renderer), roughness: 0.95, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  scene.add(new THREE.HemisphereLight('#dbe9ff', '#5a6572', 1.1));

  const sun = new THREE.DirectionalLight('#fff3dc', 2.6);
  sun.position.set(30, 50, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const s = 14;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 140 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  /** keep sun, shadow frustum and sky centred on the player */
  function follow(pos) {
    sun.target.position.copy(pos);
    sun.position.set(pos.x + 30, pos.y + 50, pos.z + 20);
    sky.position.copy(pos);
  }

  return { ground, sun, follow };
}
