/**
 * S4-01 amendment 11: renders each panel demo product's own GLB model to its single product image,
 * `seed/assets/panel-demo-images/<slug>.jpg` (1200 × 900 JPEG, light neutral studio background, environment + key light,
 * soft shadow and contact shadow, camera auto-framed from the model's bounds; see `PanelDemoView`).
 *
 *   pnpm --filter @keyif/api render:panel-demo-images [-- --only <slug>[,<slug>…]] [-- --out <dir>]
 *
 * How: three.js inside Playwright's headless Chromium (WebGL through SwiftShader, so no GPU is needed). The page, three.js
 * and the models are served by a small HTTP server inside this process on 127.0.0.1; every other request of the page is
 * aborted, so the render uses no network. Deterministic: fixed camera, lights, sizes and JPEG quality; same inputs give the
 * same files on the same Chromium build.
 *
 * Playwright and three are not dependencies of `@keyif/api`: they are resolved from `apps/web` (its e2e runner and its
 * editor), which pins `@playwright/test` and `three`; the Chromium build is Playwright's cached one
 * (`~/.cache/ms-playwright`, `pnpm --filter @keyif/web exec playwright install chromium` if it is missing).
 * Writes only into the output directory; touches no database or bucket.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { IMAGE_SIZE, PANEL_DEMO_IMAGES_DIR, PANEL_DEMO_PRODUCTS, type PanelDemoView } from './panel-demo-data';

const repoRoot = path.resolve(__dirname, '../../../..');
const webRequire = createRequire(path.join(repoRoot, 'apps/web/package.json'));
/** three's package root (its main entry is `build/three.cjs`; `package.json` is not an exported subpath). */
const threeRoot = path.resolve(path.dirname(webRequire.resolve('three')), '..');

/** The few Playwright calls used here (the package is resolved at run time from apps/web, so it has no types here). */
interface PwRoute {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(): Promise<void>;
}
interface PwPage {
  route(pattern: string, handler: (route: PwRoute) => Promise<void>): Promise<void>;
  on(event: 'console' | 'pageerror', handler: (arg: { text?: () => string; message?: string }) => void): void;
  on(event: 'requestfailed', handler: (request: { url(): string; failure(): { errorText: string } | null }) => void): void;
  goto(url: string): Promise<unknown>;
  waitForFunction(expression: string): Promise<unknown>;
  evaluate<T>(expression: string): Promise<T>;
}
interface PwBrowser {
  newPage(options: { viewport: { width: number; height: number }; deviceScaleFactor: number }): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwChromium {
  launch(options: { headless: boolean; args: string[] }): Promise<PwBrowser>;
}

const MIME: Record<string, string> = { '.js': 'text/javascript', '.glb': 'model/gltf-binary', '.html': 'text/html' };

/** Supersampling factor: rendered at 2× and scaled down in the page for clean edges. */
const SUPERSAMPLE = 2;
const JPEG_QUALITY = 0.9;

/** The page: import map for three, the studio scene and `window.renderProduct(url, view)` → JPEG data URL. */
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<style>html,body{margin:0;background:#fff}</style></head>
<body><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const W = ${IMAGE_SIZE.width}, H = ${IMAGE_SIZE.height}, SS = ${SUPERSAMPLE};
const BACKGROUND = 0xeeede9;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W * SS, H * SS, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;
const pmrem = new THREE.PMREMGenerator(renderer);
const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const loader = new GLTFLoader();

/** A soft round contact-shadow texture (radial gradient). */
function contactTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const CONTACT = contactTexture();

const VIEWS = {
  'three-quarter': { azimuth: 35, elevation: 20, fill: 0.8 },
  high: { azimuth: 25, elevation: 55, fill: 0.82 },
  front: { azimuth: 16, elevation: 6, fill: 0.84 },
};

function corners(box) {
  const out = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) out.push(new THREE.Vector3(x, y, z));
  return out;
}

/** Places the camera on the view direction so the projected bounds fill \`fill\` of the frame, centred. */
function frame(camera, box, view) {
  const az = THREE.MathUtils.degToRad(view.azimuth), el = THREE.MathUtils.degToRad(view.elevation);
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  const target = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  let dist = size.length() * 2 + 0.5;
  const pts = corners(box);
  for (let i = 0; i < 12; i += 1) {
    camera.position.copy(target).addScaledVector(dir, dist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      const v = p.clone().project(camera);
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
    }
    const scale = Math.max((maxX - minX) / (2 * view.fill), (maxY - minY) / (2 * view.fill));
    // Re-centre: move the target by the projected offset, expressed in the camera's right/up axes.
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    target.addScaledVector(right, cx * halfH * camera.aspect).addScaledVector(up, cy * halfH);
    dist *= scale;
  }
  camera.position.copy(target).addScaledVector(dir, dist);
  camera.lookAt(target);
  camera.near = Math.max(0.01, dist / 100);
  camera.far = dist * 10 + 10;
  camera.updateProjectionMatrix();
}

window.renderProduct = async (url, viewName, turnDeg) => {
  const view = VIEWS[viewName];
  if (!view) throw new Error('unknown view ' + viewName);
  const gltf = await loader.loadAsync(url);
  const model = gltf.scene;
  model.rotation.y = THREE.MathUtils.degToRad(turnDeg);
  model.updateMatrixWorld(true);
  // Opaque meshes cast and receive the key light's shadow; see-through ones (glass, sheer fabric) do neither, or they
  // darken themselves (a shadow map has no partial transparency).
  model.traverse((o) => {
    if (o.isMesh) {
      const seeThrough = [].concat(o.material).some((m) => m.transparent);
      o.castShadow = !seeThrough;
      o.receiveShadow = !seeThrough;
    }
  });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKGROUND);
  scene.environment = environment;
  scene.environmentIntensity = 0.55;
  scene.add(model);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z);

  // Key light from the upper left front; its shadow is softened (VSM radius) and fitted to the model.
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.copy(centre).add(new THREE.Vector3(-0.6, 1.4, 0.9).normalize().multiplyScalar(span * 3));
  key.target.position.copy(centre);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 12;
  key.shadow.blurSamples = 24;
  key.shadow.bias = -0.0005;
  const cam = key.shadow.camera;
  cam.left = cam.bottom = -span * 1.5;
  cam.right = cam.top = span * 1.5;
  cam.near = 0.01;
  cam.far = span * 8;
  scene.add(key, key.target);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xe8e4dc, 0.35));

  if (viewName === 'front') {
    // Wall-bound product: a shadow-catching wall just behind it.
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(span * 8, span * 8), new THREE.ShadowMaterial({ opacity: 0.3 }));
    wall.position.set(centre.x, centre.y, box.min.z - 0.05);
    wall.receiveShadow = true;
    scene.add(wall);
  } else {
    // Floor: shadow catcher plus a soft contact shadow under the footprint.
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(span * 10, span * 10), new THREE.ShadowMaterial({ opacity: 0.2 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(centre.x, box.min.y, centre.z);
    floor.receiveShadow = true;
    scene.add(floor);
    const contact = new THREE.Mesh(
      new THREE.PlaneGeometry(size.x * 1.25 + 0.05, size.z * 1.25 + 0.05),
      new THREE.MeshBasicMaterial({ map: CONTACT, transparent: true, depthWrite: false, toneMapped: false }),
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(centre.x, box.min.y + 0.0005, centre.z);
    contact.renderOrder = -1;
    scene.add(contact);
  }

  const camera = new THREE.PerspectiveCamera(30, W / H, 0.01, 100);
  frame(camera, box, view);
  renderer.render(scene, camera);

  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(renderer.domElement, 0, 0, W, H);
  scene.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) for (const m of [].concat(o.material)) m.dispose();
  });
  return out.toDataURL('image/jpeg', ${JPEG_QUALITY});
};
window.rendererReady = true;
</script></body></html>`;

/** Serves the page, three (from apps/web) and the demo models; nothing else. */
function startServer(models: ReadonlyMap<string, string>): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let file: string | null = null;
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': MIME['.html']! });
      res.end(PAGE);
      return;
    }
    try {
      if (url.pathname.startsWith('/three/')) {
        const candidate = path.resolve(threeRoot, `.${decodeURIComponent(url.pathname.slice('/three'.length))}`);
        if (candidate.startsWith(threeRoot + path.sep)) file = candidate;
      } else if (url.pathname.startsWith('/model/')) {
        file = models.get(decodeURIComponent(url.pathname.slice('/model/'.length))) ?? null;
      }
    } catch {
      // A malformed percent-encoding (URIError) is a bad request, not a crash of the server.
      res.writeHead(400);
      res.end();
      return;
    }
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function parseArgs(argv: readonly string[]): { only: Set<string> | null; outDir: string } {
  let only: Set<string> | null = null;
  let outDir = path.join(repoRoot, PANEL_DEMO_IMAGES_DIR);
  const args = argv.filter((a) => a !== '--');
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--only' && args[i + 1]) only = new Set(args[(i += 1)]!.split(','));
    else if (arg === '--out' && args[i + 1]) outDir = path.resolve(args[(i += 1)]!);
    else throw new Error(`Unknown argument: ${arg} (use --only <slug,…> and/or --out <dir>)`);
  }
  return { only, outDir };
}

async function main(): Promise<void> {
  const { only, outDir } = parseArgs(process.argv.slice(2));
  const products = PANEL_DEMO_PRODUCTS.filter((p) => !only || only.has(p.slug));
  if (only && products.length !== only.size) throw new Error(`Unknown slug in --only: ${[...only].join(', ')}`);
  const models = new Map(products.map((p) => [`${p.slug}.glb`, path.join(repoRoot, p.sourceFile)]));
  mkdirSync(outDir, { recursive: true });

  const { chromium } = webRequire('@playwright/test') as { chromium: PwChromium };
  const server = await startServer(models);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    // Any page error, failed request or blocked request fails the run (after the loop), so a broken render is never kept
    // silently.
    const problems: string[] = [];
    // No network: only this process's server.
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(`${origin}/`)) return route.continue();
      problems.push(`aborted request: ${url}`);
      return route.abort();
    });
    page.on('pageerror', (err) => {
      problems.push(`page error: ${err.message ?? ''}`);
      console.error(`page error: ${err.message ?? ''}`);
    });
    page.on('requestfailed', (request) => {
      if (!request.url().startsWith(`${origin}/`)) return; // already recorded as an aborted request
      const message = `request failed: ${request.url()} (${request.failure()?.errorText ?? 'unknown'})`;
      problems.push(message);
      console.error(message);
    });
    page.on('console', (msg) => console.log(`page: ${msg.text?.() ?? ''}`));
    await page.goto(`${origin}/`);
    await page.waitForFunction('window.rendererReady === true');
    for (const p of products) {
      const dataUrl = await page.evaluate<string>(
        `window.renderProduct(${JSON.stringify(`/model/${p.slug}.glb`)}, ${JSON.stringify(p.view satisfies PanelDemoView)}, ${p.renderTurn})`,
      );
      const jpeg = Buffer.from(dataUrl.replace(/^data:image\/jpeg;base64,/, ''), 'base64');
      const file = path.join(outDir, `${p.slug}.jpg`);
      writeFileSync(file, jpeg);
      const sha = createHash('sha256').update(jpeg).digest('hex').slice(0, 16);
      console.log(`${p.slug}: ${path.relative(repoRoot, file)} (${p.view}, ${jpeg.length} bytes, sha256 ${sha}…)`);
    }
    if (problems.length)
      throw new Error(`Rendering reported ${problems.length} problem(s); do not use the images written above:\n${problems.join('\n')}`);
  } finally {
    await browser.close();
    server.close();
  }
}

if (require.main === module)
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
