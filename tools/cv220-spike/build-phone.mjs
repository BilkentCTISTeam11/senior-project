// Builds phone.html: ONE self-contained file (inline JS; three 0.186.0 from cdn.jsdelivr.net/npm, exact version) for real-phone S0 runs.
// Usage: node build-phone.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const core = fs.readFileSync(path.join(here, 'spike.mjs'), 'utf8').replace(/^export \{ THREE \};\s*$/m, '').replace(/^export (async )?function/gm, '$1function');
const glue = `
const $ = (id) => document.getElementById(id); const fmt = (v, d = 3) => (typeof v === 'number' && isFinite(v) ? v.toFixed(d) : String(v));
const row = (name, ok, detail) => '<tr><td>' + name + '</td><td class="' + (ok ? 'ok' : 'bad') + '">' + (ok ? 'PASS' : 'FAIL') + '</td><td>' + detail + '</td></tr>';
function render(r) {
  const v = r.verdict, o = r.oval, w = r.wash, rc = r.recompile, b = r.budget.rows;
  let h = '<h2>Criteria</h2><table>';
  h += row('Oval axis ratio 2:1 +-15%, long axis follows yaw 0/45/90/135', v.oval_axisRatio_and_yaw, o.map((x) => 'yaw ' + x.yawDeg + ': ratio ' + fmt(x.axisRatio, 2) + ', axis err ' + fmt(x.axisErrDeg, 1) + ' deg').join('<br>'));
  h += row('Oval + plain + white-pad lights in one scene', v.oval_mixedScene, 'oval ratio ' + fmt(r.ovalMixed.oval_A.axisRatio, 2) + ', plain ' + fmt(r.ovalMixed.plain_B_noMap.axisRatio, 2));
  h += row('Wash gradient follows world up (tilted aim, 3 yaws, 2 wall distances)', v.wash_gradient_follows_world_up, 'max weight error ' + fmt(Math.max(...w.map((x) => x.maxWeightErr)), 3) + '; with default shadow.camera.near 0.5 the point 0.25 m below the light is unmasked (weight err ' + fmt(r.washDefaultNear[0].maxWeightErr, 2) + ')');
  h += row('No recompile after first frame (map swap, yaw, angle, penumbra, colour)', v.no_recompile_after_first_frame, 'programs ' + rc.steps.map((s) => s.programCount).join(','));
  h += row('Picking OVAL after warm-up compiles nothing', v.warmup_no_recompile_on_pick, 'compileAsync ' + fmt(r.warmup.compileAsyncMs, 0) + ' ms, first frame after warm ' + fmt(r.warmup.frameAfterWarmMs, 0) + ' ms');
  h += row('Heaviest material links with K padded maps, K<=3', b.filter((x) => x.K <= 3).every((x) => x.ok), 'max K that links: ' + v.maxKThatLinks + ' of 0..6; units ' + r.env.limits.maxTextureImageUnits);
  h += '</table><h2>Sampler / frame budget (heaviest material)</h2><table><tr><th>K</th><th>links</th><th>samplers</th><th>spare</th><th>first frame ms</th><th>frame ms @' + b[0].canvasPx.join('x') + '</th></tr>';
  for (const x of b) h += '<tr><td>' + x.K + '</td><td class="' + (x.ok ? 'ok' : 'bad') + '">' + (x.ok ? 'yes' : 'NO') + '</td><td>' + x.maxSamplersInProgram + '</td><td>' + x.samplersSpare + '</td><td>' + fmt(x.compileMs, 0) + '</td><td>' + fmt(x.frameMsMedian, 1) + (x.ok ? '' : ' (invalid)') + '</td></tr>';
  h += '</table><h2>Frame time at 1170x2532</h2><table>' + r.stress.rows.map((x) => '<tr><td>K=' + x.K + '</td><td>' + fmt(x.frameMsMedian, 1) + ' ms (' + fmt(x.fps, 0) + ' fps), worst batch ' + fmt(x.frameMsMax, 1) + '</td></tr>').join('') + '</table>';
  h += '<h2>Recompile cost</h2><p>First frame with K=2 maps: ' + fmt(rc.firstFrameMs, 0) + ' ms. Adding a map to an unmapped light recompiles: ' + rc.addingMapToUnmappedLight.recompiled + ' (' + fmt(rc.addingMapToUnmappedLight.frameMs, 0) + ' ms).</p>';
  h += '<h2>Device</h2><p>' + r.env.glRenderer + '<br>' + r.env.userAgent + '<br>units ' + r.env.limits.maxTextureImageUnits + ', varyings ' + r.env.limits.maxVaryingVectors + ', frag uniforms ' + r.env.limits.maxFragmentUniformVectors + ', RT ' + r.env.rtMode + ', dpr ' + r.env.dpr + '</p>';
  h += '<h2>Pictures</h2>' + [o[0], o[1], o[2]].map((x) => '<figure><img src="' + x.thumb + '"><figcaption>oval yaw ' + x.yawDeg + '</figcaption></figure>').join('') + '<figure><img src="' + r.ovalMixed.thumb + '"><figcaption>oval / plain / pad</figcaption></figure><figure><img src="' + w[0].thumb + '"><figcaption>wash, wall 0.5 m</figcaption></figure>';
  $('res').innerHTML = h;
  const slim = JSON.stringify(r, (k, x) => (k === 'thumb' ? undefined : x)); $('json').value = slim;
}
$('go').onclick = async () => {
  $('go').disabled = true; $('res').textContent = ''; const err = (e) => { $('status').textContent = 'ERROR: ' + (e && e.stack ? e.stack : e); $('status').className = 'bad'; };
  window.onerror = (m) => err(m);
  try { const dpr = window.devicePixelRatio; const r = await runAll({ canvas: $('c'), dpr, w: Math.round(window.innerWidth), h: Math.round(window.innerHeight), onProgress: (s) => { $('status').textContent = 'running: ' + s; } });
    $('status').textContent = 'done'; render(r); } catch (e) { err(e); } $('go').disabled = false;
};
$('copy').onclick = async () => { try { await navigator.clipboard.writeText($('json').value); $('copy').textContent = 'copied'; } catch { $('json').select(); document.execCommand('copy'); $('copy').textContent = 'copied (fallback)'; } };
`;
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CV2-20 S0 spot cookie spike</title>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/"}}</script>
<style>
:root{--bg:#fff;--fg:#1b1b1f;--mut:#666;--ok:#0a7a3d;--bad:#c0262d;--line:#ddd}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--fg:#e8e8ec;--mut:#9a9aa3;--ok:#4cc38a;--bad:#ff6b72;--line:#333}}
body{margin:0;padding:12px 16px;background:var(--bg);color:var(--fg);font:14px/1.4 -apple-system,system-ui,sans-serif}
h1{font-size:18px;margin:0 0 4px}h2{font-size:15px;margin:18px 0 6px}p{color:var(--mut);margin:4px 0}
button{font:inherit;padding:10px 16px;border-radius:8px;border:1px solid var(--line);background:var(--fg);color:var(--bg)}
table{border-collapse:collapse;width:100%;font-size:12px}td,th{border-bottom:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top}
.ok{color:var(--ok);font-weight:600}.bad{color:var(--bad);font-weight:600}
figure{display:inline-block;margin:4px;width:44%}img{width:100%;border:1px solid var(--line)}figcaption{font-size:11px;color:var(--mut)}
textarea{width:100%;height:120px;font:11px monospace;background:var(--bg);color:var(--fg);border:1px solid var(--line)}
canvas{position:fixed;left:-9999px;top:0}
</style></head>
<body>
<h1>CV2-20 S0: spot cookie spike</h1>
<p>Throwaway test, no data is sent anywhere. Tap Run, wait up to a minute (shader compiles), then screenshot the result or copy the JSON.</p>
<p><button id="go">Run</button> <button id="copy">Copy JSON</button></p>
<p id="status">idle</p><div id="res"></div>
<h2>Raw JSON</h2><textarea id="json" readonly></textarea>
<canvas id="c" width="390" height="700"></canvas>
<script type="module">
${core}
${glue}
</script></body></html>
`;
fs.writeFileSync(path.join(here, 'phone.html'), html); console.log('phone.html', html.length, 'bytes');
