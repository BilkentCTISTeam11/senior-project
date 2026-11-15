// Era8 (stairs, balustrade, handrail) reinspection, copied from era7_pass2_toolkit.js: NEW is the era8 class list and the
// viewed set uses its own sessionStorage prefix. Global stays window.__E7p2 so certifyAndFinish's gate sees it.
// Do not use era7 candidates()/clearPending() for era8 suggestions: inspect every pending box directly.
// Era7 pass 2 (frame-level recall and cross-check). Inject AFTER era7_review_toolkit.js into the review page
// (per-home gateway port). Screenshots stay in the browser and in the transcript: never save_to_disk, never a GIF.
(() => {
  const NEW = new Set(['stairs', 'balustrade', 'handrail']);
  const meta = k => manifest.frames.find(f => f.id === k);
  const overlay = () => { let el = document.getElementById('__ov'); if (!el) { el = document.createElement('canvas'); el.id = '__ov'; el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#000;'; document.body.append(el); } return el; };
  const flags = []; let view = null;
  const viewed = new Set(); const COMPLEX = 25; const detailed = new Set();
  const SK = 'e8_' + location.port;  // new prefix: an era7 viewed set must never satisfy the era8 gate
  try { const p = JSON.parse(sessionStorage.getItem(SK) || '{}'); (p.v || []).forEach(x => viewed.add(x)); (p.d || []).forEach(x => detailed.add(x)); } catch (e) {}
  const save = () => { try { sessionStorage.setItem(SK, JSON.stringify({ v: [...viewed], d: [...detailed] })); } catch (e) {} };

  // One frame, as large as the window allows. A portrait frame is shown as two halves side by side (top half left,
  // bottom half right, 12 px overlap) so details are about 1.5x larger. Magenta = new-class boxes (label + number),
  // green = every other box (thin). Footer: frame number and port. `region` shows only that image region, enlarged.
  async function frameView(i, region) {
    const k = manifest.keyframes[i], m = meta(k), f = state.frames[k], img = new Image(); img.src = '/frames/' + m.file; await img.decode();
    const c = overlay(), W = window.innerWidth, H = window.innerHeight - 16; c.width = W; c.height = window.innerHeight; c.style.display = 'block';
    const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    let regions;
    if (region) regions = [region];
    else if (m.height > m.width * 1.1) regions = [[0, 0, m.width, m.height / 2 + 12], [0, m.height / 2 - 12, m.width, m.height]];
    else regions = [[0, 0, m.width, m.height]];
    const cw = W / regions.length, parts = [];
    regions.forEach((r, q) => {
      const rw = r[2] - r[0], rh = r[3] - r[1], s = Math.min((cw - 4) / rw, H / rh), ox = q * cw;
      g.drawImage(img, r[0], r[1], rw, rh, ox, 0, rw * s, rh * s); parts.push({ r, s, ox, w: rw * s, h: rh * s });
      g.save(); g.beginPath(); g.rect(ox, 0, rw * s, rh * s); g.clip();
      f.boxes.forEach((b, j) => {
        if (b.ignore) return; const nw = NEW.has(b.class);
        g.strokeStyle = nw ? '#ff2bd6' : '#00e08a'; g.lineWidth = nw ? 2.5 : 1;
        g.strokeRect(ox + (b.box[0] - r[0]) * s, (b.box[1] - r[1]) * s, (b.box[2] - b.box[0]) * s, (b.box[3] - b.box[1]) * s);
        if (nw || region) { g.font = 'bold 11px system-ui'; g.fillStyle = nw ? '#ff2bd6' : '#00e08a'; g.fillText(j + ':' + b.class, ox + (b.box[0] - r[0]) * s + 2, (b.box[1] - r[1]) * s + 11); }
      });
      g.restore();
    });
    g.fillStyle = '#fff'; g.font = 'bold 12px system-ui'; g.fillText('#' + i + '/' + manifest.keyframes.length + ' port ' + location.port, 4, c.height - 4);
    view = { i, k, parts, w: m.width, h: m.height };
    if (!region) viewed.add(i);
    save();
    const nb = f.boxes.filter(b => !b.ignore).length;
    return { complex: nb >= COMPLEX, nonIgnoreBoxes: nb, frame: i, imageSize: [m.width, m.height], parts: parts.length, boxes: f.boxes.filter(b => !b.ignore).map((b, j) => f.boxes.indexOf(b) + ':' + b.class + (b.instance_id ? '(' + b.instance_id + ')' : '')) };
  }
  // Screenshot (x, y) in CSS pixels -> image pixel, for the frame currently shown by frameView (picks the half under x).
  const toImg = (x, y) => {
    if (!view) throw new Error('no view');
    const p = view.parts.find(q => x >= q.ox && x <= q.ox + q.w) || view.parts[view.parts.length - 1];
    return [Math.round(p.r[0] + (x - p.ox) / p.s), Math.round(p.r[1] + y / p.s)];
  };

  // Complex frame (complexFrame true / many boxes / cluttered): view it in 3 horizontal bands, each enlarged about 1.8x.
  // Call bands(i, 0), bands(i, 1), bands(i, 2), one screenshot each. A frame counts as fully viewed only after its bands.
  async function bands(i, n) {
    const m = meta(manifest.keyframes[i]); const horizontal = m.width >= m.height; const t = horizontal ? m.width : m.height, a = horizontal ? m.height : m.width;
    const lo = Math.max(0, n * t / 3 - 20), hi = Math.min(t, (n + 1) * t / 3 + 20);
    const r = horizontal ? [lo, 0, hi, a] : [0, lo, a, hi];
    const out = await frameView(i, r); detailed.add(i + ':' + n); save(); return out;
  }
  // Certify gate: every frame viewed, and every complex frame viewed in all 3 bands.
  function assertAllViewed() {
    const missing = []; manifest.keyframes.forEach((k, i) => { if (!viewed.has(i)) missing.push(i); });
    const needBands = []; manifest.keyframes.forEach((k, i) => { if (state.frames[k].boxes.filter(b => !b.ignore).length >= COMPLEX) for (let n = 0; n < 3; n++) if (!detailed.has(i + ':' + n)) needBands.push(i + ':' + n); });
    if (missing.length || needBands.length) throw new Error('not all frames viewed: missing frames ' + JSON.stringify(missing) + ' missing bands ' + JSON.stringify(needBands.slice(0, 30)));
    return { frames: manifest.keyframes.length, viewed: viewed.size, complexFrames: manifest.keyframes.filter(k => state.frames[k].boxes.filter(b => !b.ignore).length >= COMPLEX).length };
  }

  // Object consistency check: objects whose class is a split child (vase, side_table, nightstand, sideboard, desk, office_chair...)
  // and have 2 or more boxes. One sheet per object shows up to 12 of its boxes spread across frames: they must all be ONE physical object.
  const objectsToCheck = () => {
    const cnt = {}; for (const f of Object.values(state.frames)) for (const b of f.boxes) if (!b.ignore && b.instance_id && NEW.has(b.class)) cnt[b.instance_id] = (cnt[b.instance_id] || 0) + 1;
    return Object.entries(cnt).filter(([id, n]) => n >= 2).map(([id, n]) => id + ' (' + (state.objects.find(o => o.id === id) || {}).class + ', ' + n + ' boxes)');
  };
  async function objectSheet(id) {
    const items = []; manifest.keyframes.forEach((k, i) => state.frames[k].boxes.forEach((b, j) => { if (b.instance_id === id && !b.ignore) items.push({ i, k, j, box: b.box }); }));
    const pick = items.length <= 12 ? items : Array.from({ length: 12 }, (_, q) => items[Math.round(q * (items.length - 1) / 11)]);
    const c = overlay(), W = window.innerWidth, H = window.innerHeight; c.width = W; c.height = H; c.style.display = 'block';
    const g = c.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    const cols = 4, rows = 3, tw = Math.floor(W / cols), th = Math.floor(H / rows);
    for (let q = 0; q < pick.length; q++) {
      const it = pick[q], m = meta(it.k), img = new Image(); img.src = '/frames/' + m.file; await img.decode();
      const bw = it.box[2] - it.box[0], bh = it.box[3] - it.box[1], mx = Math.max(bw * 0.3, 20), my = Math.max(bh * 0.3, 20);
      const sx = Math.max(0, it.box[0] - mx), sy = Math.max(0, it.box[1] - my), ex = Math.min(m.width, it.box[2] + mx), ey = Math.min(m.height, it.box[3] + my);
      const sw = ex - sx, sh = ey - sy, s = Math.min((tw - 4) / sw, (th - 18) / sh), ox = (q % cols) * tw + 2, oy = Math.floor(q / cols) * th + 16;
      g.drawImage(img, sx, sy, sw, sh, ox, oy, sw * s, sh * s); g.strokeStyle = '#ff2bd6'; g.lineWidth = 1.5; g.strokeRect(ox + (it.box[0] - sx) * s, oy + (it.box[1] - sy) * s, bw * s, bh * s);
      g.fillStyle = '#fff'; g.font = 'bold 11px system-ui'; g.fillText('f' + it.i + ' box' + it.j, (q % cols) * tw + 3, Math.floor(q / cols) * th + 12);
    }
    g.fillStyle = '#ffd000'; g.font = 'bold 12px system-ui'; g.fillText(id + ' port ' + location.port, W - 260, H - 6);
    return { id, boxes: items.length, shown: pick.map(p => 'f' + p.i + ':b' + p.j) };
  }

  // Add a missed object as an accepted owner box. `px` = [x1,y1,x2,y2] in screenshot pixels of the current view.
  function addBox(px, cls, objectId) {
    if (!NEW.has(cls)) throw new Error('only new classes may be added: ' + cls);
    const a = toImg(px[0], px[1]), b = toImg(px[2], px[3]); const box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    if (view.parts.length > 1 && !view.parts.some(q => px[0] >= q.ox && px[2] <= q.ox + q.w)) throw new Error('draw the box inside one half');
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) throw new Error('box too small');
    if (box[0] < 0 || box[1] < 0 || box[2] > view.w || box[3] > view.h) throw new Error('box outside frame');
    if (!state.objects.find(o => o.id === objectId)) state.objects.push({ id: objectId, class: cls });
    else if (state.objects.find(o => o.id === objectId).class !== cls) throw new Error('object id used by another class');
    state.frames[view.k].boxes.push({ id: crypto.randomUUID(), class: cls, box, instance_id: objectId, ignore: false, accepted: true, origin: 'owner', provenance: [] });
    return { frame: view.i, box, cls, objectId };
  }
  // Remove boxes by index in the CURRENT frame; only pass-1 additions (id contains '-era7-' or origin teacher with a new class) or owner boxes added in pass 2.
  function removeBoxes(indices) {
    const f = state.frames[view.k], out = [];
    for (const j of [...indices].sort((a, b) => b - a)) {
      const b = f.boxes[j]; if (!b) throw new Error('no box ' + j);
      if (!NEW.has(b.class)) throw new Error('only new-class boxes can be removed here: ' + j + ':' + b.class);
      f.boxes.splice(j, 1); out.push(b.class + '#' + j);
    }
    return out;
  }
  // Class change back to the parent, or between new classes (pass-2 correction). Uses the object id, like relabel().
  function reclass(objectId, to) {
    const o = state.objects.find(x => x.id === objectId); if (!o) throw new Error('unknown object');
    let n = 0; for (const f of Object.values(state.frames)) for (const b of f.boxes) if (b.instance_id === objectId) { b.class = to; n++; }
    o.class = to; return n;
  }
  // ORCHESTRATOR ONLY (approved by the advisor): fix one box without touching the other boxes of its object. Changes the class
  // and/or moves the box to another (possibly new) instance id. Records the change for exceptions.json. Allowed class moves:
  // parent <-> child and child <-> child of the era7 split families.
  const FAM = [['table', 'side_table', 'desk', 'nightstand'], ['cabinet', 'nightstand', 'sideboard', 'filing_cabinet'], ['decoration', 'vase'], ['chair', 'armchair', 'office_chair'], ['television', 'monitor'], ['small_appliance', 'printer', 'speaker'], ['curtain', 'roller_blind'], ['radiator', 'towel_radiator']];
  const exc = [];
  function fixBox(frameIndex, boxIndex, to) {
    const k = manifest.keyframes[frameIndex], b = state.frames[k].boxes[boxIndex]; if (!b) throw new Error('no box');
    const cls = to.class || b.class; if (cls !== b.class && !FAM.some(f => f.includes(b.class) && f.includes(cls))) throw new Error('class move not allowed ' + b.class + '->' + cls);
    const inst = to.instance_id || b.instance_id;
    if (!state.objects.find(o => o.id === inst)) state.objects.push({ id: inst, class: cls });
    else if (state.objects.find(o => o.id === inst).class !== cls) throw new Error('target object has another class');
    exc.push({ box_id: b.id, from_class: b.class, from_instance_id: b.instance_id, to_class: cls, to_instance_id: inst });
    b.class = cls; b.instance_id = inst; return exc[exc.length - 1];
  }
  const excJson = () => JSON.stringify(exc);

  // Anything you are not sure about: do NOT change the labels for it. Pixel box in the current view, plus the question.
  function flag(px, question) {
    const a = toImg(px[0], px[1]), b = toImg(px[2], px[3]);
    flags.push({ port: location.port, frame: view.i, k: view.k, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], q: String(question).slice(0, 600) });
    return flags.length;
  }
  // Counts only; this is the text that leaves the page.
  const flagsJson = () => JSON.stringify(flags);
  const hide = () => { const c = document.getElementById('__ov'); if (c) c.style.display = 'none'; };

  window.__E7p2 = { objectsToCheck, objectSheet, frameView, bands, assertAllViewed, toImg, addBox, removeBoxes, reclass, flag, flagsJson, fixBox, excJson, hide, NEW };
  return Object.keys(window.__E7p2);
})();
