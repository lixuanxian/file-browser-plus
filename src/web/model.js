import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

const root = document.querySelector('main');
const viewport = document.querySelector('#viewport');
const status = document.querySelector('[role=status]');
const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
const scene = new THREE.Scene();
const background = new THREE.Color(getComputedStyle(document.body).backgroundColor);
scene.background = background;
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); } catch { /* Use a projected wireframe when GPU rendering is unavailable. */ }
const canvas = renderer?.domElement ?? document.createElement('canvas');
canvas.tabIndex = 0;
canvas.setAttribute('aria-label', viewport.getAttribute('aria-label'));
viewport.append(canvas);
const controls = new OrbitControls(camera, canvas);
const wireframe = renderer ? undefined : canvas.getContext('2d');
const edges = [];
let model;
let distance;

function paint() {
  camera.updateMatrixWorld();
  if (renderer) { renderer.render(scene, camera); return; }
  wireframe.fillStyle = background.getStyle();
  wireframe.fillRect(0, 0, canvas.width, canvas.height);
  wireframe.strokeStyle = getComputedStyle(document.body).color;
  wireframe.beginPath();
  const projected = new THREE.Vector3();
  for (let i=0; i<edges.length; i++) {
    projected.copy(edges[i]).project(camera);
    const x = (projected.x + 1) * canvas.width / 2;
    const y = (1 - projected.y) * canvas.height / 2;
    if (i % 2) wireframe.lineTo(x,y); else wireframe.moveTo(x,y);
  }
  wireframe.stroke();
}
function frame() {
  if (!model) return;
  controls.target.set(0,0,0);
  camera.position.set(distance, distance * .7, distance);
  camera.lookAt(controls.target);
  controls.update();
  paint();
}
function resize() {
  const width = Math.max(1, viewport.clientWidth);
  const height = Math.max(1, viewport.clientHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  if (renderer) { renderer.setPixelRatio(Math.min(2,window.devicePixelRatio)); renderer.setSize(width,height,false); }
  else { canvas.width = width; canvas.height = height; }
  paint();
}
function prepareEdges() {
  const point = new THREE.Vector3();
  model.traverse(node => {
    if (!node.isMesh || edges.length >= 90000) return;
    const position = node.geometry.getAttribute('position');
    const indices = node.geometry.index;
    const count = indices?.count ?? position.count;
    const stride = 3 * Math.max(1, Math.ceil(count/45000));
    for (let i=0; i+2<count && edges.length<90000; i+=stride) {
      const triangle = [0,1,2].map(j => point.fromBufferAttribute(position, indices ? indices.getX(i+j) : i+j).clone().applyMatrix4(node.matrixWorld));
      edges.push(triangle[0],triangle[1],triangle[1],triangle[2],triangle[2],triangle[0]);
    }
  });
}
async function load() {
  const file = new URL(root.dataset.url);
  const directory = new URL('.',file);
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(value => {
    if (/^data:|^blob:/i.test(value)) return value;
    const resolved = new URL(value,directory);
    if (resolved.origin !== directory.origin || !decodeURIComponent(resolved.pathname).startsWith(decodeURIComponent(directory.pathname))) {
      throw new Error('Model resources must be inside the model folder.');
    }
    return resolved.href;
  });
  const response = await fetch(file);
  if (!response.ok) throw new Error('Cannot read model.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('Model exceeds the 64 MiB preview limit.');
  const ext = root.dataset.ext;
  if (ext === 'glb' || ext === 'gltf') {
    // Decoder code always comes from the extension, independent of model resource paths.
    const draco = new DRACOLoader().setDecoderPath({ js:root.dataset.dracoJs, wasm:root.dataset.dracoWasm }).setWorkerLimit(2);
    const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
    try { model = (await loader.parseAsync(bytes, directory.href)).scene; }
    finally { draco.dispose(); }
  }
  else if (ext === 'fbx') model = new FBXLoader(manager).parse(bytes, directory.href);
  else if (ext === 'obj') model = new OBJLoader(manager).parse(new TextDecoder().decode(bytes));
  else {
    const geometry = ext === 'stl' ? new STLLoader(manager).parse(bytes) : new PLYLoader(manager).parse(bytes);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ color: geometry.getAttribute('color') ? 0xffffff : 0x6abcb1,
      vertexColors: !!geometry.getAttribute('color'), side: THREE.DoubleSide, roughness: .72 });
    model = new THREE.Mesh(geometry, material);
  }
  const bounds = new THREE.Box3().setFromObject(model);
  const span = bounds.getSize(new THREE.Vector3()).length();
  if (!Number.isFinite(span) || span <= 0) throw new Error('Model has no visible geometry.');
  const group = new THREE.Group();
  group.add(model);
  group.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-1);
  const normalized = new THREE.Group();
  normalized.scale.setScalar(2 / span);
  normalized.add(group);
  model = normalized;
  scene.add(model);
  scene.add(new THREE.HemisphereLight(0xffffff,0x8899aa,2));
  const light = new THREE.DirectionalLight(0xffffff,2);
  light.position.set(3,5,4); scene.add(light);
  scene.updateMatrixWorld(true);
  if (!renderer) prepareEdges();
  distance = 2.35;
  controls.minDistance = .12;
  controls.maxDistance = 18;
  frame();
  status.textContent = renderer ? '' : root.dataset.wireframe;
  root.dataset.ready = 'true';
}
controls.addEventListener('change',paint);
document.querySelector('#reset').addEventListener('click',frame);
canvas.addEventListener('keydown', event => {
  if (!model || !['ArrowLeft','ArrowRight','+','=','-','Home'].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'Home') { frame(); return; }
  const offset = camera.position.clone().sub(controls.target);
  if (event.key.startsWith('Arrow')) offset.applyAxisAngle(new THREE.Vector3(0,1,0),event.key==='ArrowLeft' ? -.15 : .15);
  else offset.multiplyScalar(event.key==='-' ? 1.12 : .89).clampLength(controls.minDistance, controls.maxDistance);
  camera.position.copy(controls.target).add(offset);
  controls.update(); paint();
});
new ResizeObserver(resize).observe(viewport);
resize();
load().catch(error => { status.textContent = String(error.message || error); });
