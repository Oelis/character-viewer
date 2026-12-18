// 3D stage: scene, camera, lights, animation playback, model loading and GLB export.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

export const FPS = 30; // step size for frame-by-frame
export const IMAGE_RE = /\.(png|jpe?g|tga|bmp|webp)$/i;
export const MODEL_RE = /\.(fbx|glb|gltf)$/i;
export const baseName = p => decodeURIComponent(String(p)).split(/[\\/]/).pop();

// ---------------------------------------------------------------- loading

// resolveName(fileName) -> url | undefined. Lets FBX files find their textures by file name,
// whatever absolute path the exporter wrote into them.
function makeManager(resolveName) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (/^(blob:|data:)/.test(url)) return url;
    const name = baseName(url);
    // No TGA decoder here: a .tga the model asks for may have been supplied as .png instead.
    return resolveName(name) ?? (/\.tga$/i.test(name) ? resolveName(name.replace(/\.tga$/i, '.png')) : undefined) ?? url;
  });
  // FBXLoader only loads .tga through a registered handler; a plain image loader picks up the .png stand-in.
  manager.addHandler(/\.tga$/i, new THREE.TextureLoader(manager));
  return manager;
}

function loaderFor(name, manager) {
  return /\.fbx$/i.test(name) ? new FBXLoader(manager) : new GLTFLoader(manager);
}

function unpack(result) {
  // GLTFLoader returns { scene, animations }, FBXLoader returns the object itself.
  if (result.scene) return { object: result.scene, animations: result.animations ?? [] };
  return { object: result, animations: result.animations ?? [] };
}

/** Load a model (and optional extra animation files) from the site. `folder` ends with '/'. */
export async function loadFromUrl(folder, modelFile, extraAnimFiles = [], onProgress) {
  const manager = makeManager(name => folder + encodeURIComponent(name));
  const url = folder + encodeURIComponent(modelFile);
  const main = unpack(await loaderFor(modelFile, manager).loadAsync(url, e => {
    if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total);
  }));
  for (const f of extraAnimFiles) {
    try {
      const extra = unpack(await loaderFor(f, manager).loadAsync(folder + encodeURIComponent(f)));
      main.animations.push(...extra.animations);
    } catch (err) { console.warn('Could not load animation file', f, err); }
  }
  await texturesReady(main.object);
  return main;
}

/** Load from local File objects (drag & drop / file picker). */
export async function loadFromFiles(files) {
  files = [...files];
  const models = files.filter(f => MODEL_RE.test(f.name));
  if (!models.length) throw new Error('No .fbx / .glb file in the selection.');
  const urls = new Map(files.map(f => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const manager = makeManager(name => urls.get(name.toLowerCase()));

  // The biggest model file is the character; any others are treated as extra animation files.
  models.sort((a, b) => b.size - a.size);
  const parse = async file => {
    const buffer = await file.arrayBuffer();
    if (/\.fbx$/i.test(file.name)) return unpack(new FBXLoader(manager).parse(buffer, ''));
    return unpack(await new GLTFLoader(manager).parseAsync(buffer, ''));
  };
  const main = await parse(models[0]);
  for (const extra of models.slice(1)) main.animations.push(...(await parse(extra)).animations);

  // Fallback when the FBX has no texture link: use a dropped *_D / albedo image.
  const images = files.filter(f => IMAGE_RE.test(f.name));
  const albedo = images.find(f => /(_d|_albedo|_diffuse|_basecolor|_color|_col)\.\w+$/i.test(f.name))
    ?? (images.length === 1 ? images[0] : null);
  if (albedo) {
    const tex = new THREE.TextureLoader().load(urls.get(albedo.name.toLowerCase()));
    tex.colorSpace = THREE.SRGBColorSpace;
    main.object.traverse(o => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) if (!m.map) { m.map = tex; m.color?.set(0xffffff); m.needsUpdate = true; }
    });
  }
  await texturesReady(main.object);
  return { ...main, sourceName: models[0].name };
}

function texturesReady(object) {
  const waits = [];
  object.traverse(o => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      for (const key of ['map', 'normalMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'specularMap', 'aoMap', 'roughnessMap', 'metalnessMap']) {
        const img = m[key]?.image;
        if (img instanceof HTMLImageElement && !img.complete) {
          waits.push(new Promise(r => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); }));
        }
      }
    }
  });
  return Promise.race([Promise.all(waits), new Promise(r => setTimeout(r, 15000))]);
}

// FBX gives Phong/Lambert materials; convert to PBR so FBX and GLB look the same.
function toStandard(m) {
  if (m.isMeshStandardMaterial || m.isMeshBasicMaterial) return m;
  const s = new THREE.MeshStandardMaterial({
    name: m.name,
    color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
    map: m.map ?? null,
    normalMap: m.normalMap ?? null,
    bumpMap: m.normalMap ? null : (m.bumpMap ?? null),
    emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0),
    emissiveMap: m.emissiveMap ?? null,
    alphaMap: m.alphaMap ?? null,
    aoMap: m.aoMap ?? null,
    transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest,
    side: m.side, vertexColors: m.vertexColors,
    roughness: 0.8, metalness: 0,
  });
  if (m.normalScale && s.normalMap) s.normalScale.copy(m.normalScale);
  return s;
}

// ---------------------------------------------------------------- viewer

export class Viewer {
  constructor(container) {
    this.container = container;
    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(renderer.domElement);

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x262a33);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10000);
    this.camera.position.set(2, 1.6, 3);
    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3d48, 2.2));
    this.sun = new THREE.DirectionalLight(0xffffff, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    const rim = this.rim = new THREE.DirectionalLight(0x9db8ff, 1.2);
    scene.add(this.sun, this.sun.target, rim);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.3 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    scene.add(this.ground);
    this.grid = null;

    this.model = null; this.mixer = null; this.skeletonHelper = null;
    this.clips = []; this.current = -1; this.action = null;
    this.playing = false; this.speed = 1; this.loop = true;
    this.showGrid = true; this.showSkeleton = false; this.wireframe = false;
    this.restPose = new Map();
    this.onChange = () => {};     // clip / play state changed
    this.onTime = () => {};       // time moved

    this.clock = new THREE.Clock();
    new ResizeObserver(() => this.resize()).observe(container);
    this.setActive(true);
  }

  setActive(on) {
    this.clock.getDelta();
    this.renderer.setAnimationLoop(on ? () => this.tick() : null);
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  tick() {
    const dt = this.clock.getDelta();
    if (this.mixer && this.playing) {
      this.mixer.update(dt * this.speed);
      this.onTime();
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  clear() {
    if (!this.model) return;
    this.mixer?.stopAllAction();
    this.scene.remove(this.model);
    if (this.skeletonHelper) { this.scene.remove(this.skeletonHelper); this.skeletonHelper.dispose?.(); }
    this.model.traverse(o => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      for (const m of [].concat(o.material)) {
        for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
        m.dispose();
      }
    });
    this.model = null; this.mixer = null; this.skeletonHelper = null;
    this.clips = []; this.current = -1; this.action = null; this.playing = false;
    this.restPose.clear();
    this.onChange(); this.onTime();
  }

  setModel(object, animations) {
    this.clear();
    this.model = object;
    object.traverse(o => {
      this.restPose.set(o, [o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
      o.material = Array.isArray(o.material) ? o.material.map(toStandard) : toStandard(o.material);
    });
    this.scene.add(object);
    this.mixer = new THREE.AnimationMixer(object);
    this.mixer.addEventListener('finished', () => this.setPlaying(false));
    this.skeletonHelper = new THREE.SkeletonHelper(object);
    this.scene.add(this.skeletonHelper);
    this.clips = (animations ?? []).filter(c => c.duration > 0);
    this.applyDisplay();
    this.frame();
    this.onChange(); this.onTime();
  }

  findClip(name) {
    if (!name) return -1;
    const lower = name.toLowerCase();
    return this.clips.findIndex(c => c.name.toLowerCase() === lower);
  }

  defaultClipIndex(preferred) {
    const i = this.findClip(preferred);
    if (i >= 0) return i;
    const idle = this.clips.findIndex(c => /idle/i.test(c.name));
    return idle >= 0 ? idle : (this.clips.length ? 0 : -1);
  }

  selectClip(i, autoplay = true) {
    if (!this.mixer || !this.clips[i]) return;
    this.mixer.stopAllAction();
    this.current = i;
    this.action = this.mixer.clipAction(this.clips[i]);
    this.action.reset();
    this.applyLoop();
    this.action.play();
    this.setPlaying(autoplay);
    this.mixer.update(0);
    this.onChange(); this.onTime();
  }

  get duration() { return this.action ? this.action.getClip().duration : 0; }
  get time() { return this.action ? this.action.time : 0; }

  setPlaying(p) {
    this.playing = !!p && !!this.action;
    if (this.action) this.action.paused = !this.playing;
    this.onChange();
  }

  togglePlay() {
    if (!this.action) return;
    if (!this.playing && !this.loop && this.action.time >= this.duration - 1e-4) { this.action.reset(); }
    this.action.enabled = true;
    this.action.play();
    this.setPlaying(!this.playing);
  }

  seek(t) {
    if (!this.action) return;
    this.action.enabled = true;
    this.action.play();
    this.action.time = THREE.MathUtils.clamp(t, 0, this.duration);
    this.action.paused = !this.playing;
    this.mixer.update(0);
    this.onTime();
  }

  step(frames) {
    if (!this.action) return;
    this.setPlaying(false);
    const d = this.duration;
    let t = this.action.time + frames / FPS;
    t = this.loop ? ((t % d) + d) % d : t;
    this.seek(t);
  }

  setLoop(on) { this.loop = on; this.applyLoop(); }
  applyLoop() {
    if (!this.action) return;
    this.action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    this.action.clampWhenFinished = !this.loop;
  }

  setDisplay({ grid, skeleton, wireframe }) {
    if (grid !== undefined) this.showGrid = grid;
    if (skeleton !== undefined) this.showSkeleton = skeleton;
    if (wireframe !== undefined) this.wireframe = wireframe;
    this.applyDisplay();
  }
  applyDisplay() {
    if (this.grid) this.grid.visible = this.showGrid;
    if (this.skeletonHelper) this.skeletonHelper.visible = this.showSkeleton;
    this.model?.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) m.wireframe = this.wireframe; });
  }

  frame() {
    if (!this.model) return;
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model, true);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const s = Math.max(size.x, size.y, size.z) || 1;

    const dist = s / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) * 1.35;
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(new THREE.Vector3(0.55, 0.2, 1).normalize().multiplyScalar(dist));
    this.camera.near = s / 200; this.camera.far = s * 200;
    this.camera.updateProjectionMatrix();
    this.controls.update();

    this.ground.position.y = box.min.y;
    this.ground.scale.setScalar(s * 20);
    if (this.grid) this.scene.remove(this.grid);
    this.grid = new THREE.GridHelper(s * 6, 24, 0x555b6a, 0x363b47);
    this.grid.position.y = box.min.y + s * 0.0005;
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);

    this.sun.position.copy(center).add(new THREE.Vector3(1, 2, 1.3).multiplyScalar(s));
    this.sun.target.position.copy(center);
    this.rim.position.copy(center).add(new THREE.Vector3(-1.5, 1, -1.5).multiplyScalar(s));
    const c = this.sun.shadow.camera, r = s * 2;
    c.left = -r; c.right = r; c.top = r; c.bottom = -r; c.near = s * 0.1; c.far = s * 8;
    c.updateProjectionMatrix();
  }

  /** Square image of the current view (center crop), as a Blob. */
  async capture(size = 512, type = 'image/webp') {
    const gridWas = this.grid?.visible, skelWas = this.skeletonHelper?.visible;
    if (this.grid) this.grid.visible = false;
    if (this.skeletonHelper) this.skeletonHelper.visible = false;
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const side = Math.min(src.width, src.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d').drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, size, size);
    if (this.grid) this.grid.visible = gridWas;
    if (this.skeletonHelper) this.skeletonHelper.visible = skelWas;
    return new Promise(r => canvas.toBlob(r, type, 0.9));
  }

  /** Export the current model + all clips as a single binary .glb (textures embedded). */
  async exportGlb() {
    if (!this.model) throw new Error('No model loaded.');
    const wasTime = this.time, wasPlaying = this.playing, wasClip = this.current;
    this.mixer.stopAllAction();
    for (const [o, [p, q, s]] of this.restPose) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
    this.model.updateMatrixWorld(true);
    const clips = this.clips.map(c => c.clone().optimize());
    try {
      return await new GLTFExporter().parseAsync(this.model, {
        binary: true, animations: clips, onlyVisible: false, maxTextureSize: 2048,
      });
    } finally {
      if (wasClip >= 0) { this.selectClip(wasClip, wasPlaying); this.seek(wasTime); }
    }
  }
}
