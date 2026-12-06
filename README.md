# Baseplate Runner

A third-person 3D game prototype (three.js, no build step). A rigged character runs and jumps around a huge baseplate.

## Controls
| Input | Action |
|---|---|
| W A S D / arrows | Run (relative to the camera) |
| Space | Jump |
| Mouse | Look (click the game to capture the mouse, Esc to release) |
| Mouse wheel | Zoom camera |
| Touch | Drag to look |

## Run locally
ES modules need a web server (opening `index.html` directly won't work):

```bash
python3 -m http.server 8000      # or: npx serve
# open http://localhost:8000
```

## Publish on GitHub Pages
Push to GitHub, then **Settings → Pages → Deploy from a branch → `main` / `(root)`**.
Everything is static and three.js is vendored in `vendor/`, so no install or build is needed.

## How it works
- `assets/character.glb` – the rigged model (Blender Rigify skeleton).
- `assets/running.fbx`, `assets/running_jump.fbx` – Mixamo animations.
- `src/retarget.js` – the Mixamo skeleton and the character's skeleton have different bone names and orientations, so
  at load time the Mixamo motion is **retargeted** (baked in world space) onto the character's own bones and turned
  into normal `AnimationClip`s. It also re-parents the limb bones onto the deform spine (the Rigify export loses the
  constraints that did this in Blender) and removes root motion. There is no idle animation in the provided files,
  so a simple procedural idle (arms down + breathing) is generated.
- `src/player.js` – movement, camera, jump physics. Jump height/air time are derived from the jump clip's own takeoff and
  landing times so the feet touch down exactly when the animation does. Tweak `CONFIG` at the top (run speed, gravity, ...).
- `src/world.js` – baseplate (2000 x 2000 m with a 4 m grid), sky, lighting and shadows.

## Adding more animations
Drop another Mixamo FBX (same "mixamorig" skeleton) into `assets/`, load it in `src/main.js`, and run it through
`retargetMixamo(...)` exactly like the run clip.
