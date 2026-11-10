// Builds phone.html: ONE self-contained file (inline JS; three 0.186.0 from cdn.jsdelivr.net/npm, exact version) for real-phone S0 runs.
// Usage: node build-phone.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const core = fs.readFileSync(path.join(here, 'spike.mjs'), 'utf8').replace(/^export \{ THREE \};\s*$/m, '').replace(/^export (async )?function/gm, '$1function');
const glue = `
const $ = (id) => document.getElementById(id); const fmt = (v, d = 3) => (typeof v === 'number' && isFinite(v) ? v.toFixed(d) : String(v));
const INV = (why) => '<span class="inv">INVALID</span>';
const row = (name, ok, detail) => '<tr><td>' + name + '</td><td class="' + (ok === 'INVALID' ? 'inv' : ok ? 'ok' : 'bad') + '">' + (ok === 'INVALID' ? 'INVALID' : ok ? 'PASS' : 'FAIL') + '</td><td>' + detail + '</td></tr>';
function banner(r) {
  const el = $('banner'); const cl = r.contextLost; window.__finalBanner = true;
  if (!cl) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.innerHTML = 'WebGL context lost at ' + cl.stage + '<br><small>' + (cl.reason || '') + (cl.thrown ? ' | threw: ' + String(cl.thrown).slice(0, 200) : '') + '<br>events: ' + ((r.events || cl.events || []).map((e) => e.type + '@' + e.stage + ' ' + e.tMs + 'ms').join('; ') || 'none fired') + '<br>Stages before the loss are valid; the rest are INVALID, not PASS or FAIL.</small>';
}
function render(r) {
  banner(r); const v = r.verdict || {}, o = r.oval, w = r.wash, rc = r.recompile, b = r.budget && r.budget.rows;
  let h = '';
  if (r.contextLost) h += '<p class="bad">Run is INVALID from stage "' + r.contextLost.stage + '". Stages completed: ' + (r.stagesRun || []).join(', ') + '</p>';
  h += '<h2>Criteria</h2><table>';
  h += row('Oval axis ratio 2:1 +-15%, long axis follows yaw 0/45/90/135', v.oval_axisRatio_and_yaw ?? 'INVALID', o ? o.map((x) => 'yaw ' + x.yawDeg + ': ratio ' + fmt(x.axisRatio, 2) + ', axis err ' + fmt(x.axisErrDeg, 1) + ' deg').join('<br>') : 'not run');
  h += row('Oval + plain + white-pad lights in one scene', v.oval_mixedScene ?? 'INVALID', r.ovalMixed ? 'oval ratio ' + fmt(r.ovalMixed.oval_A.axisRatio, 2) + ', plain ' + fmt(r.ovalMixed.plain_B_noMap.axisRatio, 2) : 'not run');
  h += row('Wash gradient follows world up (tilted aim, 3 yaws, 2 wall distances)', v.wash_gradient_follows_world_up ?? 'INVALID', w ? 'max weight error ' + fmt(Math.max(...w.map((x) => x.maxWeightErr)), 3) + '; with default shadow.camera.near 0.5 the point 0.25 m below the light is unmasked (weight err ' + fmt(r.washDefaultNear[0].maxWeightErr, 2) + ')' : 'not run');
  h += row('No recompile after first frame (map swap, yaw, angle, penumbra, colour)', v.no_recompile_after_first_frame ?? 'INVALID', rc ? 'programs ' + rc.steps.map((s) => s.programCount).join(',') + ', link failures ' + rc.linkFailuresAfterFirstFrame : 'not run');
  h += row('Picking OVAL after warm-up compiles nothing', v.warmup_no_recompile_on_pick ?? 'INVALID', r.warmup ? 'compileAsync ' + fmt(r.warmup.compileAsyncMs, 0) + ' ms, first frame after warm ' + fmt(r.warmup.frameAfterWarmMs, 0) + ' ms' : 'not run');
  h += row('Heaviest material links with K padded maps, K<=3', b ? b.filter((x) => x.K <= 3).every((x) => x.ok) : 'INVALID', b ? 'max K that links: ' + v.maxKThatLinks + ' of 0..6; units ' + (r.env.limits && r.env.limits.maxTextureImageUnits) : 'not run');
  h += '</table>';
  if (b) {
    h += '<h2>Sampler / frame budget (heaviest material)</h2><table><tr><th>K</th><th>links</th><th>samplers</th><th>spare</th><th>first frame ms</th><th>frame ms @' + b[0].canvasPx.join('x') + '</th></tr>';
    for (const x of b) h += '<tr><td>' + x.K + '</td><td class="' + (x.ok ? 'ok' : 'bad') + '">' + (x.ok ? 'yes' : 'NO') + '</td><td>' + x.maxSamplersInProgram + '</td><td>' + x.samplersSpare + '</td><td>' + fmt(x.compileMs, 0) + '</td><td>' + fmt(x.frameMsMedian, 1) + (x.ok ? '' : ' (invalid)') + '</td></tr>';
    h += '</table>';
  }
  if (r.stress) h += '<h2>Frame time at 1170x2532</h2><table>' + r.stress.rows.map((x) => '<tr><td>K=' + x.K + '</td><td>' + fmt(x.frameMsMedian, 1) + ' ms (' + fmt(x.fps, 0) + ' fps), worst batch ' + fmt(x.frameMsMax, 1) + '</td></tr>').join('') + '</table>';
  if (rc) h += '<h2>Recompile cost</h2><p>First frame with K=2 maps: ' + fmt(rc.firstFrameMs, 0) + ' ms. Adding a map to an unmapped light recompiles: ' + rc.addingMapToUnmappedLight.recompiled + ' (' + fmt(rc.addingMapToUnmappedLight.frameMs, 0) + ' ms).</p>';
  const e = r.env || {}; const lim = e.limits || {};
  h += '<h2>Device</h2><p>' + e.glRenderer + '<br>' + e.userAgent + '<br>units ' + lim.maxTextureImageUnits + ', varyings ' + lim.maxVaryingVectors + ', frag uniforms ' + lim.maxFragmentUniformVectors + ', RT ' + e.rtMode + ', dpr ' + e.dpr + ', in iframe ' + e.inIframe + '</p>';
  if (r.attempts) h += '<p>Context attempts: ' + r.attempts.map((a) => '#' + a.attempt + ' rt=' + a.rtMode + (a.bad ? ' BAD(' + a.bad + ')' : ' ok')).join('; ') + '</p>';
  if (r.events && r.events.length) h += '<p>Context events: ' + r.events.map((x) => x.type + '@' + x.stage).join('; ') + '</p>';
  if (o && o.every((x) => x.thumb)) h += '<h2>Pictures</h2>' + [o[0], o[1], o[2]].map((x) => '<figure><img src="' + x.thumb + '"><figcaption>oval yaw ' + x.yawDeg + '</figcaption></figure>').join('') + (r.ovalMixed ? '<figure><img src="' + r.ovalMixed.thumb + '"><figcaption>oval / plain / pad</figcaption></figure>' : '') + (w ? '<figure><img src="' + w[0].thumb + '"><figcaption>wash, wall 0.5 m</figcaption></figure>' : '');
  $('res').innerHTML = h;
  const slim = JSON.stringify(r, (k, x) => (k === 'thumb' ? undefined : x)); $('json').value = slim;
}
$('c').addEventListener('webglcontextlost', () => { if (window.__finalBanner) return; const b = $('banner'); b.style.display = 'block'; b.textContent = 'WebGL context lost (event) during: ' + $('status').textContent; });
$('go').onclick = async () => {
  $('go').disabled = true; $('res').textContent = ''; window.__finalBanner = false; $('banner').style.display = 'none'; const err = (e) => { $('status').textContent = 'ERROR: ' + (e && e.stack ? e.stack : e); $('status').className = 'bad'; };
  window.onerror = (m) => err(m);
  try { const dpr = window.devicePixelRatio; const r = await runAll({ canvas: $('c'), dpr, w: Math.round(window.innerWidth), h: Math.round(window.innerHeight), onProgress: (s) => { $('status').textContent = 'running: ' + s; } });
    $('status').textContent = (r.contextLost ? 'finished INVALID: WebGL context lost at ' + r.contextLost.stage : 'done'); render(r); } catch (e) { err(e); } $('go').disabled = false;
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
canvas{position:fixed;right:0;bottom:0;width:2px;height:2px}
#banner{display:none;position:sticky;top:0;z-index:9;background:#c0262d;color:#fff;padding:10px 12px;margin:0 -16px 8px;font-weight:700}
#banner small{font-weight:400;display:block;margin-top:4px;word-break:break-word}.inv{color:#b8860b;font-weight:600}
</style></head>
<body>
<div id="banner"></div>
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
