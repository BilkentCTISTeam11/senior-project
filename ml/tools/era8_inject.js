// Era8 inject: the subset of era7_review_toolkit.js + era8_review_toolkit.js used for the stairs-group round, pasted with
// javascript_tool (the page CSP blocks fetch/script src). Same viewed-set key (e8_<port>), COMPLEX=25 band rule and
// certifyAndFinish gate. Pending suggestions are inspected one by one (pend/acceptPending), never via candidates()/clearPending().
(() => {
  const NEW = new Set(['stairs', 'balustrade', 'handrail']);
  const meta = k => manifest.frames.find(f => f.id === k);
  const overlay = () => { let el = document.getElementById('__ov'); if (!el) { el = document.createElement('canvas'); el.id = '__ov'; el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#000;'; document.body.append(el); } return el; };
  const flags = []; let view = null;
  const viewed = new Set(); const COMPLEX = 25; const detailed = new Set();
  const SK = 'e8_' + location.port;
  try { const p = JSON.parse(sessionStorage.getItem(SK) || '{}'); (p.v || []).forEach(x => viewed.add(x)); (p.d || []).forEach(x => detailed.add(x)); } catch (e) {}
  const saveV = () => { try { sessionStorage.setItem(SK, JSON.stringify({ v: [...viewed], d: [...detailed] })); } catch (e) {} };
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
      (f.pending_boxes || []).forEach((p, j) => {
        g.setLineDash([6, 4]); g.strokeStyle = '#ffd000'; g.lineWidth = 2.5;
        g.strokeRect(ox + (p.box[0] - r[0]) * s, (p.box[1] - r[1]) * s, (p.box[2] - p.box[0]) * s, (p.box[3] - p.box[1]) * s); g.setLineDash([]);
        g.font = 'bold 12px system-ui'; g.fillStyle = '#ffd000'; g.fillText('P' + j + ':' + p.class, ox + (p.box[0] - r[0]) * s + 2, (p.box[1] - r[1]) * s + 13);
      });
      g.restore();
    });
    g.fillStyle = '#fff'; g.font = 'bold 12px system-ui'; g.fillText('#' + i + '/' + manifest.keyframes.length + ' port ' + location.port, 4, c.height - 4);
    view = { i, k, parts, w: m.width, h: m.height };
    if (!region) viewed.add(i);
    saveV();
    const nb = f.boxes.filter(b => !b.ignore).length;
    return { complex: nb >= COMPLEX, n: nb, i, pending: (f.pending_boxes || []).map((p, j) => 'P' + j + ':' + p.class), era8: f.boxes.filter(b => NEW.has(b.class)).map(b => f.boxes.indexOf(b) + ':' + b.class) };
  }
  const toImg = (x, y) => {
    if (!view) throw new Error('no view');
    const p = view.parts.find(q => x >= q.ox && x <= q.ox + q.w) || view.parts[view.parts.length - 1];
    return [Math.round(p.r[0] + (x - p.ox) / p.s), Math.round(p.r[1] + y / p.s)];
  };
  async function bands(i, n) {
    const m = meta(manifest.keyframes[i]); const horizontal = m.width >= m.height; const t = horizontal ? m.width : m.height, a = horizontal ? m.height : m.width;
    const lo = Math.max(0, n * t / 3 - 20), hi = Math.min(t, (n + 1) * t / 3 + 20);
    const r = horizontal ? [lo, 0, hi, a] : [0, lo, a, hi];
    const out = await frameView(i, r); detailed.add(i + ':' + n); saveV(); return out;
  }
  function assertAllViewed() {
    const missing = []; manifest.keyframes.forEach((k, i) => { if (!viewed.has(i)) missing.push(i); });
    const needBands = []; manifest.keyframes.forEach((k, i) => { if (state.frames[k].boxes.filter(b => !b.ignore).length >= COMPLEX) for (let n = 0; n < 3; n++) if (!detailed.has(i + ':' + n)) needBands.push(i + ':' + n); });
    if (missing.length || needBands.length) throw new Error('not all frames viewed: missing frames ' + JSON.stringify(missing) + ' missing bands ' + JSON.stringify(needBands.slice(0, 30)));
    return { frames: manifest.keyframes.length, viewed: viewed.size, complexFrames: manifest.keyframes.filter(k => state.frames[k].boxes.filter(b => !b.ignore).length >= COMPLEX).length };
  }
  const complexList = () => manifest.keyframes.map((k, i) => [i, state.frames[k].boxes.filter(b => !b.ignore).length]).filter(x => x[1] >= COMPLEX).map(x => x[0]);
  const pendingFrames = () => manifest.keyframes.map((k, i) => [i, (state.frames[k].pending_boxes || []).map(p => p.class)]).filter(x => x[1].length);
  // Accept pending suggestion Pj of the current frame as a box of object objectId (era8 class only).
  function acceptPending(j, objectId) {
    const f = state.frames[view.k], p = (f.pending_boxes || [])[j]; if (!p) throw new Error('no pending ' + j);
    if (!NEW.has(p.class)) throw new Error('not era8');
    if (!state.objects.find(o => o.id === objectId)) state.objects.push({ id: objectId, class: p.class });
    else if (state.objects.find(o => o.id === objectId).class !== p.class) throw new Error('object id used by another class');
    p.instance_id = objectId; p.accepted = true; f.boxes.push(p); f.pending_boxes.splice(j, 1); return { frame: view.i, cls: p.class, objectId };
  }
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
  // Box in image pixels (for boxes spanning both halves of a portrait frame).
  function addImg(box, cls, objectId) {
    if (!NEW.has(cls)) throw new Error('only new classes may be added: ' + cls);
    box = box.map(Math.round);
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) throw new Error('box too small');
    if (box[0] < 0 || box[1] < 0 || box[2] > view.w || box[3] > view.h) throw new Error('box outside frame');
    if (!state.objects.find(o => o.id === objectId)) state.objects.push({ id: objectId, class: cls });
    else if (state.objects.find(o => o.id === objectId).class !== cls) throw new Error('object id used by another class');
    state.frames[view.k].boxes.push({ id: crypto.randomUUID(), class: cls, box, instance_id: objectId, ignore: false, accepted: true, origin: 'owner', provenance: [] });
    return { frame: view.i, box, cls, objectId };
  }
  // Class-specific doubt (Commons holdout): an accepted ignore box, no object id; the eval export turns it into a class ignore region.
  function pushIgnore(box, cls) {
    if (!NEW.has(cls)) throw new Error('only new classes may be added: ' + cls);
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) throw new Error('box too small');
    if (box[0] < 0 || box[1] < 0 || box[2] > view.w || box[3] > view.h) throw new Error('box outside frame');
    state.frames[view.k].boxes.push({ id: crypto.randomUUID(), class: cls, box, instance_id: null, ignore: true, accepted: true, origin: 'owner', provenance: [] });
    return { frame: view.i, box, cls, ignore: true };
  }
  function addIgnore(px, cls) {
    const a = toImg(px[0], px[1]), b = toImg(px[2], px[3]);
    if (view.parts.length > 1 && !view.parts.some(q => px[0] >= q.ox && px[2] <= q.ox + q.w)) throw new Error('draw the box inside one half');
    return pushIgnore([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], cls);
  }
  const addIgnoreImg = (box, cls) => pushIgnore(box.map(Math.round), cls);
  function flag(px, question) {
    const a = toImg(px[0], px[1]), b = toImg(px[2], px[3]);
    flags.push({ port: location.port, frame: view.i, k: view.k, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], q: String(question).slice(0, 600) });
    try { sessionStorage.setItem('e8f_' + location.port, JSON.stringify(flags)); } catch (e) {}
    return flags.length;
  }
  try { (JSON.parse(sessionStorage.getItem('e8f_' + location.port) || '[]')).forEach(x => flags.push(x)); } catch (e) {}
  const flagsJson = () => JSON.stringify(flags);
  const hide = () => { const c = document.getElementById('__ov'); if (c) c.style.display = 'none'; };
  async function certifyAndFinish() {
    assertAllViewed();
    for (const k of manifest.keyframes) { const f = state.frames[k]; f.pending_classes = []; f.new_classes_started = false; f.pending_boxes = []; f.reviewed = true; f.exhaustive = false; f.exhaustive_classes = []; }
    state.finished = false; await save();
    const a = await (await fetch('/api/state')).json(); const La = a.labels.labels || a.labels;
    if (Object.values(La.frames).some(f => f.exhaustive)) throw new Error('scope not cleared');
    for (const k of manifest.keyframes) { const f = state.frames[k]; f.exhaustive = true; f.exhaustive_classes = [...classes]; }
    await save(); state.finished = true; await save();
    const b = await (await fetch('/api/state')).json(); const Lb = b.labels.labels || b.labels;
    return { finished: Lb.finished, frames: Object.keys(Lb.frames).length, ['exhaustive' + classes.length]: Object.values(Lb.frames).filter(f => f.exhaustive && (f.exhaustive_classes || []).length === classes.length).length, pending: Object.values(Lb.frames).reduce((n, f) => n + (f.pending_boxes || []).length, 0), revision: b.revision };
  }
  window.__E7p2 = { frameView, bands, assertAllViewed, toImg, addBox, addImg, addIgnore, addIgnoreImg, acceptPending, flag, flagsJson, hide, complexList, pendingFrames, NEW };
  window.__E8 = { ...window.__E7p2, certifyAndFinish };
  return Object.keys(window.__E8);
})();
