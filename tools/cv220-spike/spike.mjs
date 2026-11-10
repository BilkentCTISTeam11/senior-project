// CV2-20 S0 spike (THROWAWAY, deleted after docs/tasks/catalog/CV2-20-S0-report.md). No production code, no assets.
// Question: does a map-only three r186 SpotLight (no castShadow) render an oval / wash cookie correctly,
// without recompiles, within the sampler and varying budget of a phone GPU?
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const H = 2.58; // ceiling spot height (m), spec 14.4 / 6.4
const LIN = THREE.LinearSRGBColorSpace;
const lin = (v) => new THREE.Color().setRGB(v, v, v, LIN);
const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const p95 = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] : 0; };

// ---------------------------------------------------------------- procedural cookies (64x64 RGBA8, spec 14.3)
function dataTexture(n, fill) {
  const data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = Math.max(0, Math.min(1, fill((i + 0.5) / n * 2 - 1, (j + 0.5) / n * 2 - 1)));
    const o = (j * n + i) * 4; data[o] = data[o + 1] = data[o + 2] = Math.round(v * 255); data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; return t;
}
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** White ellipse, long semi-axis = full cookie width (u), short = ratio (v). Black outside, soft edge. */
export function ovalTexture(ratio = 0.5, soft = 0.12) {
  return dataTexture(64, (u, v) => 1 - smooth(1 - soft, 1, Math.hypot(u, v / ratio)));
}
export function whiteTexture() { // shared 1x1 white pad
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; return t;
}

// ---------------------------------------------------------------- light-frame math (mirrors Matrix4.lookAt, up = +Y)
function lightBasis(pos, target) {
  const z = pos.clone().sub(target).normalize();
  const x = new THREE.Vector3(0, 1, 0).cross(z);
  if (x.lengthSq() === 0) { z.x += 1e-4; z.normalize(); x.set(0, 1, 0).cross(z); }
  x.normalize(); const y = z.clone().cross(x);
  return { x, y, z };
}
/** Wash cookie: weight(v) = min(1, Et / Eraw(v)) on the wall plane z = -w (before yaw), u = 0 column. Returns texture + sampler. */
function washTexture(pos, target, halfAngle, wallDist, Et) {
  const { x, y, z } = lightBasis(pos, target); const ta = Math.tan(halfAngle);
  const Eraw = (v) => {
    const dir = x.clone().multiplyScalar(0).add(y.clone().multiplyScalar(v * ta)).sub(z).normalize();
    if (dir.z >= -1e-6) return 0;
    const t = (-wallDist - pos.z) / dir.z; if (t <= 0) return 0;
    return Math.abs(dir.z) / (t * t); // cos(wall incidence) / d^2 per unit intensity
  };
  const col = []; for (let j = 0; j < 64; j++) { const v = (j + 0.5) / 64 * 2 - 1; const e = Eraw(v); col.push(e <= 0 ? 1 : Math.min(1, Et / e)); }
  const tex = dataTexture(64, (u, v) => col[Math.max(0, Math.min(63, Math.floor((v + 1) / 2 * 64)))]);
  const sample = (vv) => { const f = (vv + 1) / 2 * 64 - 0.5; const j0 = Math.max(0, Math.min(63, Math.floor(f))), j1 = Math.min(63, j0 + 1), a = Math.max(0, Math.min(1, f - j0)); return col[j0] * (1 - a) + col[j1] * a; };
  return { tex, sample, Eraw, basis: { x, y, z } };
}

// ---------------------------------------------------------------- renderer + float-ish readback
let R = null; // { renderer, canvas, rtMode }
function ctx(canvas, skip = []) {
  if (R) return R;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
  renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  R = { renderer, canvas, rtMode: null, stage: 'init', events: [], probeLostAt: null };
  const ev = (type) => R.events.push({ type, stage: R.stage, tMs: Math.round(performance.now()) });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); ev('webglcontextlost'); }); // preventDefault: allow a restore
  canvas.addEventListener('webglcontextrestored', () => ev('webglcontextrestored'));
  R.rtMode = probeRt(renderer, skip); return R;
}
/** True when the context is unusable: lost flag, null limits, or a float read-back that does not return what was rendered. */
function healthBad() {
  const gl = R.renderer.getContext();
  if (gl.isContextLost()) return 'gl.isContextLost()';
  if (gl.getParameter(gl.MAX_TEXTURE_SIZE) === null) return 'getParameter returned null';
  try {
    const rt = makeRT(4, 4); const sc = new THREE.Scene(); sc.background = new THREE.Color().setRGB(0.5, 0.5, 0.5, LIN);
    R.renderer.setRenderTarget(rt); R.renderer.render(sc, new THREE.PerspectiveCamera()); R.renderer.setRenderTarget(null); const b = readRT(rt); rt.dispose();
    if (gl.isContextLost()) return 'gl.isContextLost() after probe render';
    if (!(Math.abs(b[0] - 0.5) < 0.02)) return 'read-back probe returned ' + b[0];
  } catch (e) { return 'probe threw ' + e; }
  return null;
}
const readTypeFor = { float: THREE.FloatType, half: THREE.HalfFloatType, byte: THREE.UnsignedByteType };
function makeRT(w, h, mode = R.rtMode) {
  return new THREE.WebGLRenderTarget(w, h, { type: readTypeFor[mode], format: THREE.RGBAFormat, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
}
function readRT(rt) {
  const { renderer, rtMode } = R; const n = rt.width * rt.height * 4;
  if (rtMode === 'float') { const b = new Float32Array(n); renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, b); return b; }
  if (rtMode === 'half') { const u = new Uint16Array(n); renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, u); const b = new Float32Array(n); for (let i = 0; i < n; i++) b[i] = THREE.DataUtils.fromHalfFloat(u[i]); return b; }
  const u = new Uint8Array(n); renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, u); const b = new Float32Array(n); for (let i = 0; i < n; i++) b[i] = u[i] / 255; return b;
}
function probeRt(renderer, skip = []) { // pick the first readable HDR target: float, then half, then byte (values > 1 must survive)
  const gl = renderer.getContext();
  for (const mode of ['float', 'half', 'byte']) {
    if (skip.includes(mode)) continue;
    try {
      R.rtMode = mode; const rt = makeRT(4, 4, mode); const sc = new THREE.Scene(); sc.background = new THREE.Color().setRGB(2.5, 2.5, 2.5, LIN);
      renderer.setRenderTarget(rt); renderer.render(sc, new THREE.PerspectiveCamera()); renderer.setRenderTarget(null);
      const b = readRT(rt); rt.dispose();
      if (gl.isContextLost()) { R.probeLostAt = mode; return null; }
      if (mode === 'byte' ? b[0] > 0.9 : Math.abs(b[0] - 2.5) < 0.05) return mode;
    } catch (e) { if (gl.isContextLost()) { R.probeLostAt = mode; return null; } }
  }
  return 'byte';
}
function renderToRT(scene, cam, rt) { const { renderer } = R; renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null); return readRT(rt); }
const lum = (b, i) => (b[i * 4] + b[i * 4 + 1] + b[i * 4 + 2]) / 3;

// thumbnails: linear float buffer -> data URL (peak-normalised, gamma 2.2) for the report / phone page
function thumb(buf, w, h, peak) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); const im = g.createImageData(w, h);
  for (let r = 0; r < h; r++) for (let x = 0; x < w; x++) { const si = ((h - 1 - r) * w + x) * 4, di = (r * w + x) * 4; for (let k = 0; k < 3; k++) im.data[di + k] = Math.round(255 * Math.pow(Math.min(1, buf[si + k] / peak), 1 / 2.2)); im.data[di + 3] = 255; }
  g.putImageData(im, 0, 0); return c.toDataURL('image/png');
}

// ---------------------------------------------------------------- T1 oval
function floorScene(spots) { // spots: [{pos:[x,z], yawDeg|null, map, angle, I, offset}]
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0, 0, 0);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.MeshLambertMaterial({ color: lin(0.8) })); floor.rotation.x = -Math.PI / 2; scene.add(floor);
  const lights = spots.map((s) => {
    const L = new THREE.SpotLight(0xffffff, s.I ?? 20, 0, s.angle, s.penumbra ?? 0.0, 2); L.position.set(s.pos[0], H, s.pos[1]);
    const eps = s.eps ?? 1e-3; let off = [0, 0];
    if (s.yawDeg != null) { const yw = rad(s.yawDeg); const d = [Math.cos(yw), -Math.sin(yw)]; off = [-d[1] * eps, d[0] * eps]; } // (zx,zz) = (-d.z, d.x): lookAt's u axis = (zz,0,-zx) = d
    else off = [0, 0];
    L.target.position.set(s.pos[0] - off[0], 0, s.pos[1] - off[1]);
    if (s.map) { L.map = s.map; L.shadow.camera.near = 0.05; } scene.add(L, L.target); return L;
  });
  return { scene, lights };
}
function topCamera(half) { const c = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 30); c.position.set(0, 10, 0); c.up.set(0, 0, -1); c.lookAt(0, 0, 0); return c; }
function ellipseFit(cookie, ref, N, half, cx, cz, radius) {
  // ratio image = cookie / ref inside the reference footprint; mask = ratio >= 0.5; moments in world (x,z)
  let peak = 0; for (let i = 0; i < N * N; i++) peak = Math.max(peak, lum(ref, i));
  let m = 0, sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0, foot = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const i = r * N + c; const ry = ref[i * 4]; if (ry < 0.04 * peak) continue;
    const x = -half + (c + 0.5) * 2 * half / N, z = half - (r + 0.5) * 2 * half / N; if (Math.hypot(x - cx, z - cz) > radius) continue;
    foot++; const q = lum(cookie, i) / lum(ref, i); if (q < 0.5) continue;
    m++; sx += x; sz += z; sxx += x * x; szz += z * z; sxz += x * z;
  }
  if (m < 50) return { ok: false, mask: m };
  const mx = sx / m, mz = sz / m, cxx = sxx / m - mx * mx, czz = szz / m - mz * mz, cxz = sxz / m - mx * mz;
  const tr = cxx + czz, det = cxx * czz - cxz * cxz, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc; const ang = 0.5 * Math.atan2(2 * cxz, cxx - czz); // principal axis (x,z)
  return { ok: true, mask: m, foot, cx: mx, cz: mz, semiLong: 2 * Math.sqrt(l1), semiShort: 2 * Math.sqrt(Math.max(l2, 0)), axisRatio: Math.sqrt(l1 / Math.max(l2, 1e-12)), longAxisDeg: ((deg(ang) % 180) + 180) % 180 };
}
const angDiff180 = (a, b) => { let d = Math.abs(((a - b) % 180) + 180) % 180; return Math.min(d, 180 - d); };

function ovalCase(yaw, opts = {}) {
  const N = 512, half = 4, angle = rad(opts.beam ? opts.beam / 2 : 30); const white = whiteTexture(), oval = ovalTexture();
  const rt = makeRT(N, N), cam = topCamera(half);
  const ref = floorScene([{ pos: [0, 0], yawDeg: yaw, map: white, angle, eps: opts.eps }]); const refBuf = renderToRT(ref.scene, cam, rt);
  const t = floorScene([{ pos: [0, 0], yawDeg: yaw, map: oval, angle, eps: opts.eps }]); const buf = renderToRT(t.scene, cam, rt);
  const fit = ellipseFit(buf, refBuf, N, half, 0, 0, Math.tan(angle) * H * 1.05);
  const exLong = Math.tan(angle) * H, exShort = exLong * 0.5; const exp = yaw; let peak = 0; for (let i = 0; i < N * N; i++) peak = Math.max(peak, lum(buf, i));
  const out = { yawDeg: yaw, beamDeg: deg(angle) * 2, eps: opts.eps ?? 1e-3, ...fit, expectedSemiLong: exLong, expectedSemiShort: exShort, expectedAxisRatio: 2, expectedLongAxisDeg: ((-exp % 180) + 180) % 180 };
  // expected long-axis direction d = (cos yaw, -sin yaw) in (x,z) -> angle atan2(dz,dx) = -yaw
  if (fit.ok) { out.axisErrDeg = angDiff180(fit.longAxisDeg, out.expectedLongAxisDeg); out.ratioErrPct = Math.abs(fit.axisRatio - 2) / 2 * 100; out.pass = out.ratioErrPct <= 15 && out.axisErrDeg <= 5; } else out.pass = false;
  if (!opts.noThumb) out.thumb = thumb(buf, N, N, peak);
  rt.dispose(); white.dispose(); oval.dispose(); return out;
}

/** Mixed scene: oval light + plain light (no map) + white-pad map light in one scene, same program. */
function ovalMixed() {
  const N = 768, half = 6, angle = rad(30); const white = whiteTexture(), oval = ovalTexture(); const rt = makeRT(N, N), cam = topCamera(half);
  const mk = (a, b, c) => floorScene([{ pos: [-3.6, -2], yawDeg: 45, map: a, angle }, { pos: [3.6, -2], yawDeg: null, map: b, angle }, { pos: [0, 3.4], yawDeg: 90, map: c, angle }]);
  const ref = mk(white, null, white), buf0 = renderToRT(ref.scene, cam, rt); // reference: ALL maps white / none (plain circles)
  const t = mk(oval, null, white), buf1 = renderToRT(t.scene, cam, rt);
  const fitA = ellipseFit(buf1, buf0, N, half, -3.6, -2, 1.6), fitB = ellipseFit(buf1, buf0, N, half, 3.6, -2, 1.6), fitC = ellipseFit(buf1, buf0, N, half, 0, 3.4, 1.6);
  let peak = 0; for (let i = 0; i < N * N; i++) peak = Math.max(peak, lum(buf1, i));
  const out = { oval_A: fitA, plain_B_noMap: fitB, white_pad_C: fitC, programsAfter: R.renderer.info.programs.length,
    pass: !!(fitA.ok && fitB.ok && fitC.ok && Math.abs(fitA.axisRatio - 2) / 2 <= 0.15 && fitB.axisRatio < 1.08 && fitC.axisRatio < 1.08 && angDiff180(fitA.longAxisDeg, 135) <= 5), thumb: thumb(buf1, N, N, peak) };
  rt.dispose(); white.dispose(); oval.dispose(); return out;
}

// ---------------------------------------------------------------- T2 wash
function washCase(yawDeg, wallDist, nearM = 0.05) {
  const W = 400, Hh = 260, ppm = 100, I = 2.5; const rt = makeRT(W, Hh);
  const pos = new THREE.Vector3(0, H, 0), target = new THREE.Vector3(0, 0.5 * H, -wallDist);
  const axis = target.clone().sub(pos).normalize(); const a1 = Math.acos(axis.dot(new THREE.Vector3(0, -1, 0)));
  const ray = new THREE.Vector3(0, H - 0.25, -wallDist).sub(pos).normalize(); const a2 = Math.acos(ray.dot(new THREE.Vector3(0, -1, 0)));
  const half = Math.max(rad(30), Math.min(rad(60), Math.abs(a2 - a1) + rad(3))); const tiltDeg = deg(a1);
  const Et = (() => { const p = new THREE.Vector3(0, -1.5, -wallDist); return (Math.abs(p.z) / p.length()) / p.lengthSq(); })(); // Eraw at 1.5 m drop
  const wash = washTexture(pos, target, half, wallDist, Et); const white = whiteTexture();
  const build = (map) => {
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0, 0, 0); const g = new THREE.Group(); g.rotation.y = rad(yawDeg); scene.add(g);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(8, 2.6), new THREE.MeshLambertMaterial({ color: lin(0.8) })); wall.position.set(0, 1.3, -wallDist); g.add(wall);
    const L = new THREE.SpotLight(0xffffff, I, 0, half, 0.5, 2); L.position.copy(pos); L.target.position.copy(target); L.map = map; L.shadow.camera.near = nearM; g.add(L, L.target);
    const cam = new THREE.OrthographicCamera(-2, 2, 1.3, -1.3, 0.1, 30); cam.position.set(0, 1.3, 5); g.add(cam); scene.updateMatrixWorld(true);
    // camera inside the rotated group: orient to look at -z local
    cam.lookAt(new THREE.Vector3(0, 1.3, 0).applyMatrix4(g.matrixWorld)); return { scene, cam };
  };
  const a = build(white), b = build(wash.tex); const ref = renderToRT(a.scene, a.cam, rt), ck = renderToRT(b.scene, b.cam, rt);
  const px = (buf, x, y) => { // average 5 columns around lateral x (m), height y (m)
    const c0 = Math.round((x + 2) * ppm), r = Math.round(y * ppm); let s = 0; for (let k = -2; k <= 2; k++) s += lum(buf, r * W + c0 + k); return s / 5; };
  const drops = [0.25, 0.5, 1.0, 1.5, 2.0].map((d) => {
    const y = H - d, plain = px(ref, 0, y), cookie = px(ck, 0, y);
    const P = new THREE.Vector3(0, y, -wallDist).sub(pos); const b2 = wash.basis; const dz = -P.dot(b2.z), v = P.dot(b2.y) / dz / Math.tan(half);
    const expected = wash.sample(v); const measured = plain > 1e-6 ? cookie / plain : NaN;
    return { drop: d, plain, cookie, measuredWeight: measured, expectedWeight: expected, err: Math.abs(measured - expected), v };
  });
  const lat = (buf) => { const y = H - 1.0; return [px(buf, -0.4, y), px(buf, 0.4, y)]; }; const [l, r] = lat(ck);
  let peak = 0; for (let i = 0; i < W * Hh; i++) peak = Math.max(peak, lum(ck, i));
  const out = { yawDeg, wallDist, shadowCameraNear: nearM, halfAngleDeg: deg(half), aimTiltDeg: tiltDeg, drops, lateralSymmetryPct: Math.abs(l - r) / ((l + r) / 2) * 100,
    gradientRatioPlain_2m_over_0p5m: drops[4].plain / drops[1].plain, gradientRatioCookie_2m_over_0p5m: drops[4].cookie / drops[1].cookie,
    maxWeightErr: Math.max(...drops.map((d) => d.err)), thumb: thumb(ck, W, Hh, peak) };
  out.pass = out.maxWeightErr <= 0.08 && out.lateralSymmetryPct <= 5 && out.gradientRatioCookie_2m_over_0p5m > 3 * out.gradientRatioPlain_2m_over_0p5m;
  rt.dispose(); white.dispose(); wash.tex.dispose(); return out;
}

// ---------------------------------------------------------------- room builder for recompile / budget / frame time
function noiseTex(n, seed, srgb) {
  const d = new Uint8Array(n * n * 4); let s = seed; for (let i = 0; i < n * n; i++) { s = (s * 1664525 + 1013904223) >>> 0; const v = 128 + ((s >>> 24) - 128) * 0.4; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  const t = new THREE.DataTexture(d, n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true; return t;
}
let RECT_INIT = false;
function roomScene(K, o = {}) {
  const tag = o.tag || 'room'; const key = () => tag; // unique program cache key per test so compile counts are not polluted by earlier tests
  if (!RECT_INIT) { RectAreaLightUniformsLib.init(); RECT_INIT = true; }
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0.02, 0.02, 0.03);
  if (!R.pmrem) { R.pmrem = new THREE.PMREMGenerator(R.renderer); R.env = R.pmrem.fromScene(new RoomEnvironment(), 0.04).texture; }
  scene.environment = R.env; scene.environmentIntensity = 0.15;
  const tex = noiseTex(256, 7, true), nrm = noiseTex(256, 11, false), orm = noiseTex(256, 13, false);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5, 4), new THREE.MeshPhysicalMaterial({ map: tex, normalMap: nrm, roughnessMap: orm, metalnessMap: orm, aoMap: orm, roughness: 0.8, metalness: 0.0, clearcoat: 0 })); floor.material.customProgramCacheKey = key;
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const wm = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }); wm.customProgramCacheKey = key; const mkWall = (w, h, p, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wm); m.position.set(...p); m.rotation.y = ry; m.receiveShadow = true; scene.add(m); };
  mkWall(5, H, [0, H / 2, -2], 0); mkWall(5, H, [0, H / 2, 2], Math.PI); mkWall(4, H, [-2.5, H / 2, 0], Math.PI / 2); mkWall(4, H, [2.5, H / 2, 0], -Math.PI / 2);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(5, 4), new THREE.MeshStandardMaterial({ color: lin(0.8) })); ceil.material.customProgramCacheKey = key; ceil.rotation.x = Math.PI / 2; ceil.position.y = H; scene.add(ceil);
  const sun = new THREE.DirectionalLight(0xfff0d8, 0.3); sun.position.set(3, 4, 2); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); scene.add(sun, sun.target);
  const lamp = new THREE.PointLight(0xffd8a0, 8, 0, 2); lamp.position.set(-1.5, 1.2, 1); lamp.castShadow = true; lamp.shadow.mapSize.set(512, 512); scene.add(lamp);
  for (const x of [-1, 1]) { const ra = new THREE.RectAreaLight(0xffffff, 3, 1.0, 0.1); ra.position.set(x, H - 0.05, 0); ra.rotation.x = -Math.PI / 2; scene.add(ra); }
  const white = o.white ?? whiteTexture(); const spots = [];
  for (let i = 0; i < 6; i++) { const x = -1.5 + (i % 3) * 1.5, z = i < 3 ? -0.9 : 0.9; const L = new THREE.SpotLight(0xffd7a8, 18, 0, rad(30), 0.3, 2); L.position.set(x, H - 0.02, z); L.target.position.set(x, 0, z); if (i < K) L.map = white; scene.add(L, L.target); spots.push(L); }
  return { scene, spots, white, tex };
}
const programIds = () => R.renderer.info.programs.map((p) => p.id).sort((a, b) => a - b);
function samplerStats(gl, prog) {
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); let samplers = 0; const names = [];
  for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(prog, i); if ([gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_3D, 0x8DC5 /* SAMPLER_CUBE_SHADOW */, gl.SAMPLER_2D_ARRAY_SHADOW].includes(u.type)) { samplers += u.size; names.push(u.name); } }
  return { samplers, names };
}
function varyingInfo(gl, p) { // only the vSpotLightCoord array length is used (the other declarations are dead-stripped by the linker, so a row count would mislead)
  const src = gl.getShaderSource(p.fragmentShader) || ''; let rows = 0; let spot = 0;
  for (const m of src.matchAll(/^\s*(?:out|varying)\s+(?:highp\s+|mediump\s+)?(float|vec2|vec3|vec4|mat3|mat4)\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?\s*;/gm)) { const n = m[3] ? +m[3] : 1; rows += n * (m[1] === 'mat3' ? 3 : m[1] === 'mat4' ? 4 : 1); if (m[2] === 'vSpotLightCoord') spot = n; }
  return { rows, spot }; }
function glLimits(gl) { return { maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), maxCombinedTextureImageUnits: gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS), maxVertexTextureImageUnits: gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS), maxVaryingVectors: gl.getParameter(gl.MAX_VARYING_VECTORS), maxFragmentUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS), maxVertexUniformVectors: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS), maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) }; }
// performance.now() is 1 ms coarse in WebKit, so time batches of frames closed by one 1-pixel readback and divide.
function timeBatches(renderer, gl, scene, cam, batches = 6, per = 10) {
  const out = []; for (let b = 0; b < batches; b++) { const t0 = performance.now(); for (let i = 0; i < per; i++) renderer.render(scene, cam); sync(gl); out.push((performance.now() - t0) / per); }
  return { median: median(out), max: Math.max(...out), min: Math.min(...out) };
}
const sync = (gl) => { const b = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); };

/** T3: after the first frame (K padded maps mounted) changing map textures, yaw, angle, penumbra, intensity, colour never recompiles. */
function recompileTest(K = 2) {
  const { renderer } = R; const gl = renderer.getContext(); renderer.setSize(200, 300, false); const cam = new THREE.PerspectiveCamera(60, 200 / 300, 0.1, 30); cam.position.set(0, 1.6, 1.9); cam.lookAt(0, 0.8, -1);
  const oval = ovalTexture(), wash = whiteTexture(); const room = roomScene(K, { white: whiteTexture(), tag: 'rc' });
  const before = new Set(programIds()); const t0 = performance.now(); renderer.render(room.scene, cam); sync(gl); const firstFrameMs = performance.now() - t0;
  const linkBad = R.renderer.info.programs.filter((p) => !gl.getProgramParameter(p.program, gl.LINK_STATUS)).length; const afterFirst = programIds(); const created = afterFirst.filter((i) => !before.has(i));
  const steps = []; const snap = (name) => { renderer.render(room.scene, cam); sync(gl); const ids = programIds(); steps.push({ name, programCount: ids.length, same: ids.join() === afterFirst.join() }); };
  snap('second frame');
  room.spots[0].map = oval; snap('slot0 white -> oval texture'); room.spots[1].map = oval; snap('slot1 white -> oval texture');
  const a = room.spots[0]; a.target.position.set(a.position.x - 1e-3, 0, a.position.z); a.target.updateMatrixWorld(); snap('slot0 yaw/target offset 1e-3');
  a.angle = rad(45); a.penumbra = 0.5; snap('slot0 angle + penumbra'); a.intensity = 40; a.color.set(0xa0c0ff); snap('slot0 intensity + colour');
  room.spots[3].angle = rad(20); room.spots[3].intensity = 0; snap('slot3 (no map) angle, intensity 0');
  room.spots[0].map = room.white; room.spots[1].map = room.white; snap('back to white pad');
  // expected recompile: a light WITHOUT a map receives one (numSpotMaps K -> K+1)
  const beforeAdd = programIds().length; room.spots[2].map = oval; const t1 = performance.now(); renderer.render(room.scene, cam); sync(gl); const addMapMs = performance.now() - t1; const afterAdd = programIds().length;
  // warm-up claim: compileAsync for K+1 maps then render must not recompile
  const out = { K, linkFailuresAfterFirstFrame: linkBad, firstFrameMs, programsCreatedByFirstFrame: created.length, steps, noRecompileAfterFirstFrame: steps.every((s) => s.same),
    addingMapToUnmappedLight: { programsBefore: beforeAdd, programsAfter: afterAdd, recompiled: afterAdd !== beforeAdd, frameMs: addMapMs } };
  return out;
}
async function warmupTest() {
  const { renderer } = R; const gl = renderer.getContext(); const cam = new THREE.PerspectiveCamera(60, 200 / 300, 0.1, 30); cam.position.set(0, 1.6, 1.9); cam.lookAt(0, 0.8, -1);
  const room = roomScene(0, { tag: 'wu' }); renderer.render(room.scene, cam); sync(gl); // scene without maps
  const nBefore = programIds().length; const room2 = { ...room };
  for (let i = 0; i < 2; i++) room.spots[i].map = whiteTexture(); // user opens optic picker: mount K padded maps
  const t0 = performance.now(); const hasAsync = typeof renderer.compileAsync === 'function'; if (hasAsync) await renderer.compileAsync(room.scene, cam); const compileMs = performance.now() - t0;
  const nWarm = programIds().length; const t1 = performance.now(); renderer.render(room.scene, cam); sync(gl); const frameAfterWarmMs = performance.now() - t1;
  room.spots[0].map = ovalTexture(); room.spots[1].map = whiteTexture(); renderer.render(room.scene, cam); sync(gl); const nPick = programIds().length;
  return { hasCompileAsync: hasAsync, compileAsyncMs: compileMs, programsBefore: nBefore, programsAfterWarmup: nWarm, programsAfterPickingOval: nPick, pickCompiledNothing: nPick === nWarm, frameAfterWarmMs };
}
/** T4: sampler budget and frame time vs K padded maps, heaviest material (Physical + map/normal/rough/metal/ao + sun + lamp shadow + 2 area lights + env + 6 spots). */
function budgetTest(opts) {
  const { renderer } = R; const gl = renderer.getContext(); let dpr = Math.min(opts.dpr || 1, 2); const cw = Math.min(opts.w || 390, 600), ch = Math.min(opts.h || 700, 1300); dpr = Math.min(dpr, 1170 / cw, 2532 / ch); // device px never above 1170x2532, whatever the window size
  renderer.setPixelRatio(dpr); renderer.setSize(cw, ch, false);
  const cam = new THREE.PerspectiveCamera(65, cw / ch, 0.1, 30); cam.position.set(0, 1.6, 1.9); cam.lookAt(0, 0.9, -1);
  const rows = []; const limits = glLimits(gl); const frames = opts.frames || 40;
  for (const K of [0, 1, 2, 3, 4, 5, 6]) {
    const room = roomScene(K, { white: whiteTexture(), tag: 'b' + K }); const before = new Set(programIds()); let ok = true, err = null; const t0 = performance.now();
    try { renderer.render(room.scene, cam); sync(gl); } catch (e) { ok = false; err = String(e); }
    const compileMs = performance.now() - t0; const created = R.renderer.info.programs.filter((p) => !before.has(p.id));
    let maxSamplers = 0, spotCoords = null, heaviest = null; for (const p of created) { const s = samplerStats(gl, p.program); if (s.samplers > maxSamplers) { maxSamplers = s.samplers; heaviest = s.names; } const vi = varyingInfo(gl, p); spotCoords = Math.max(spotCoords ?? 0, vi.spot); }
    const linkFail = created.filter((p) => !gl.getProgramParameter(p.program, gl.LINK_STATUS)).map((p) => (gl.getProgramInfoLog(p.program) || 'link failed').slice(0, 300)); if (linkFail.length) { ok = false; err = (err ? err + ' | ' : '') + linkFail.join(' || '); }
    for (let i = 0; i < 4; i++) { renderer.render(room.scene, cam); sync(gl); }
    const tb = timeBatches(renderer, gl, room.scene, cam);
    rows.push({ K, ok, err, linkFailures: linkFail.length, compileMs, programsCreated: created.length, maxSamplersInProgram: maxSamplers, samplersSpare: limits.maxTextureImageUnits - maxSamplers, numSpotLightCoords: spotCoords, frameMsMedian: tb.median, frameMsMax: tb.max, fps: 1000 / tb.median, canvasPx: [Math.round(cw * dpr), Math.round(ch * dpr)] });
    rows[rows.length - 1].samplerNames = heaviest; rows[rows.length - 1].perProgramSamplers = created.map((p) => samplerStats(gl, p.program).samplers);
    rows[rows.length - 1].lampShadowActive = created.some((p) => (gl.getShaderSource(p.vertexShader) || '').includes('vPointShadowCoord[ 1 ]'));
  }
  return { limits, dpr, rows };
}

/** Frame cost of K padded maps at a phone-sized framebuffer (1170x2532), same programs as the budget pass. */
function stressTest(opts) {
  const { renderer } = R; const gl = renderer.getContext(); renderer.setPixelRatio(1); renderer.setSize(1170, 2532, false);
  const cam = new THREE.PerspectiveCamera(65, 1170 / 2532, 0.1, 30); cam.position.set(0, 1.6, 1.9); cam.lookAt(0, 0.9, -1); const frames = opts.stressFrames || 30; const rows = [];
  for (const K of [0, 2, 3]) {
    const room = roomScene(K, { white: whiteTexture(), tag: 'b' + K }); for (let i = 0; i < 4; i++) { renderer.render(room.scene, cam); sync(gl); }
    const tb = timeBatches(renderer, gl, room.scene, cam, 6, 6);
    rows.push({ K, frameMsMedian: tb.median, frameMsMax: tb.max, fps: 1000 / tb.median });
  }
  return { canvasPx: [1170, 2532], rows };
}

// ---------------------------------------------------------------- driver
export async function runAll(opts = {}) {
  const say = opts.onProgress || (() => {}); const attempts = []; const skip = [];
  let canvas = opts.canvas || document.createElement('canvas'); canvas.width = canvas.width || 390; canvas.height = canvas.height || 700;
  const allEvents = [];
  for (let attempt = 0; attempt < 3; attempt++) { // a context that dies during the read-back probe is retried on a fresh canvas without that render-target type
    ctx(canvas, skip); const gl0 = R.renderer.getContext(); await new Promise((r) => setTimeout(r, 0));
    const bad = R.rtMode === null ? 'lost during probe of ' + R.probeLostAt : healthBad();
    attempts.push({ attempt, rtMode: R.rtMode, bad, events: [...R.events] }); allEvents.push(...R.events);
    if (!bad) break;
    if (R.probeLostAt) skip.push(R.probeLostAt); else skip.push(R.rtMode);
    try { R.renderer.dispose(); } catch (e) { /* ignore */ } R = null; canvas = document.createElement('canvas'); canvas.width = 390; canvas.height = 700;
  }
  const res = { three: THREE.REVISION, attempts, events: allEvents, contextLost: null, stagesRun: [], env: { userAgent: navigator.userAgent, dpr: window.devicePixelRatio, screen: [screen.width, screen.height], inIframe: window.top !== window } };
  if (!R || attempts[attempts.length - 1].bad) { res.contextLost = { stage: 'init', reason: attempts[attempts.length - 1].bad, events: allEvents }; res.invalid = true; return res; }
  const { renderer, rtMode } = R; const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  Object.assign(res.env, { glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), glVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), webgl2: renderer.capabilities.isWebGL2, rtMode, limits: glLimits(gl), maxTextures: renderer.capabilities.maxTextures });
  // Every stage runs, then the context is health-checked. If it died, that stage's numbers are discarded and later stages are skipped (INVALID, not PASS/FAIL).
  const stage = async (name, fn) => {
    if (res.contextLost) return undefined; R.stage = name; say(name); let out; let err = null;
    try { out = await fn(); } catch (e) { err = String(e && e.stack ? e.stack : e); }
    await new Promise((r) => setTimeout(r, 0)); const bad = healthBad();
    if (bad) { res.contextLost = { stage: name, reason: bad, events: [...R.events], thrown: err }; return undefined; }
    if (err) { res.errors = (res.errors || []).concat([name + ': ' + err]); return undefined; }
    res.stagesRun.push(name); return out;
  };
  res.oval = await stage('oval yaw', () => { const o = [0, 45, 90, 135].map((y) => ovalCase(y)); res.ovalNoOffsetInfo = ovalCase(0, { eps: 0, noThumb: true }); return o; });
  res.ovalMixed = await stage('oval mixed', () => ovalMixed());
  res.ovalBeam90 = await stage('oval beam 90', () => ovalCase(45, { beam: 90, noThumb: true }));
  res.wash = await stage('wash', () => { const o = []; for (const w of [0.5, 0.9]) for (const y of [0, 90, 180]) o.push(washCase(y, w)); res.washDefaultNear = [0.5, 0.9].map((w) => washCase(0, w, 0.5)); return o; }); // washDefaultNear: info, three's default shadow.camera.near = 0.5
  res.recompile = await stage('recompile', () => recompileTest(2));
  res.warmup = await stage('warmup', () => warmupTest());
  res.budget = await stage('budget', () => budgetTest(opts));
  res.stress = await stage('stress', () => stressTest(opts));
  res.events = [...allEvents, ...R.events.filter((e) => !allEvents.includes(e))];
  const V = {}; const set = (k, f) => { V[k] = res.contextLost && !f ? 'INVALID' : f; };
  V.oval_axisRatio_and_yaw = res.oval ? res.oval.every((o) => o.pass) : 'INVALID'; V.oval_mixedScene = res.ovalMixed ? res.ovalMixed.pass : 'INVALID';
  V.wash_gradient_follows_world_up = res.wash ? res.wash.every((w) => w.pass) : 'INVALID'; V.no_recompile_after_first_frame = res.recompile ? res.recompile.noRecompileAfterFirstFrame && res.recompile.linkFailuresAfterFirstFrame === 0 : 'INVALID';
  V.warmup_no_recompile_on_pick = res.warmup ? res.warmup.pickCompiledNothing : 'INVALID'; V.budgetAllLinked = res.budget ? res.budget.rows.every((r) => r.ok) : 'INVALID'; V.maxKThatLinks = res.budget ? Math.max(-1, ...res.budget.rows.filter((r) => r.ok).map((r) => r.K)) : 'INVALID';
  res.verdict = V; res.invalid = !!res.contextLost; return res;
}
export { THREE };
