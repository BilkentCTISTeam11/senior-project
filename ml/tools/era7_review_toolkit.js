// Era7 reinspection helpers, injected into the review page (gateway per-home port) with javascript_tool.
// The page globals state, manifest, classes, revision, save() must exist. Pixels stay on the server and in the
// browser; never save screenshots to disk. Counts and class names are the only outputs that leave the page.
(() => {
  const PAR = new Set(['decoration', 'table', 'cabinet', 'chair', 'armchair', 'television', 'small_appliance', 'curtain', 'radiator']);
  const iou = (a, b) => { const x = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), y = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])); const i = x * y; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i); };
  const overlay = () => { let el = document.getElementById('__ov'); if (!el) { el = document.createElement('canvas'); el.id = '__ov'; el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#000;'; document.body.append(el); } return el; };
  const meta = k => manifest.frames.find(f => f.id === k);

  // One entry per physical object of a split-parent class: best (largest, not edge-clipped) box, hints from suggestions.
  function objIndex() {
    const byInst = {};
    for (const [k, f] of Object.entries(state.frames)) for (const b of f.boxes) { if (b.ignore || !b.instance_id) continue; (byInst[b.instance_id] ||= []).push({ k, b }); }
    const list = [];
    for (const [id, arr] of Object.entries(byInst)) {
      if (!PAR.has(arr[0].b.class)) continue;
      let best = null, bs = -1; const hints = {};
      for (const { k, b } of arr) {
        const m = meta(k), w = b.box[2] - b.box[0], h = b.box[3] - b.box[1];
        const edge = (b.box[0] < 3 || b.box[1] < 3 || b.box[2] > m.width - 3 || b.box[3] > m.height - 3) ? 0.6 : 1;
        if (w * h * edge > bs) { bs = w * h * edge; best = { k, b }; }
        for (const p of (state.frames[k].pending_boxes || [])) if (iou(p.box, b.box) >= 0.4) hints[p.class] = (hints[p.class] || 0) + 1;
      }
      list.push({ id, cls: arr[0].b.class, n: arr.length, k: best.k, box: best.b.box, hints });
    }
    list.sort((a, b) => a.cls < b.cls ? -1 : a.cls > b.cls ? 1 : a.id.localeCompare(b.id, undefined, { numeric: true }));
    return list;
  }

  // Suggestions that do not overlap any existing box (IoU < 0.5): the only ones that can be new objects.
  const candPid = {};
  function candidates() {
    const out = []; for (const x of Object.keys(candPid)) delete candPid[x];
    for (const k of manifest.keyframes) {
      const f = state.frames[k];
      (f.pending_boxes || []).forEach((p, j) => {
        let bi = 0; for (const b of f.boxes) { if (b.ignore) continue; const v = iou(p.box, b.box); if (v > bi) bi = v; }
        if (bi < 0.5) { candPid[k + '#' + j] = p.id; out.push({ id: k + '#' + j, cls: p.class, n: p.votes, k, box: p.box, hints: {}, j }); }
      });
    }
    return out;
  }

  // Contact sheet: 12 crops (4 x 3) with the class label and object id list returned as text.
  async function sheet(items) {
    const c = overlay(), W = window.innerWidth, H = window.innerHeight; c.width = W; c.height = H; c.style.display = 'block';
    const g = c.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    const cols = 4, rows = 3, tw = Math.floor(W / cols), th = Math.floor(H / rows);
    for (let q = 0; q < items.length; q++) {
      const it = items[q], m = meta(it.k), img = new Image(); img.src = '/frames/' + m.file; await img.decode();
      const bw = it.box[2] - it.box[0], bh = it.box[3] - it.box[1], mx = bw * 0.12, my = bh * 0.12;
      const sx = Math.max(0, it.box[0] - mx), sy = Math.max(0, it.box[1] - my), ex = Math.min(m.width, it.box[2] + mx), ey = Math.min(m.height, it.box[3] + my);
      const sw = ex - sx, sh = ey - sy, s = Math.min((tw - 4) / sw, (th - 18) / sh), col = q % cols, row = Math.floor(q / cols), ox = col * tw + 2, oy = row * th + 16;
      g.drawImage(img, sx, sy, sw, sh, ox, oy, sw * s, sh * s);
      g.strokeStyle = '#00e08a'; g.lineWidth = 1; g.strokeRect(ox + (it.box[0] - sx) * s, oy + (it.box[1] - sy) * s, bw * s, bh * s);
      g.fillStyle = '#fff'; g.font = 'bold 11px system-ui';
      g.fillText((q + 1) + ' ' + it.cls + ' x' + it.n + (Object.keys(it.hints).length ? ' ?' + Object.keys(it.hints).join('/') : ''), col * tw + 3, row * th + 12);
    }
    g.fillStyle = '#ffd000'; g.font = 'bold 12px system-ui'; g.fillText('port ' + location.port, W - 70, H - 6);
    return items.map((it, q) => (q + 1) + ' ' + it.id + ' ' + it.cls + ' n=' + it.n + (Object.keys(it.hints).length ? ' hints=' + JSON.stringify(it.hints) : ''));
  }
  const hide = () => { const c = document.getElementById('__ov'); if (c) c.style.display = 'none'; };

  // Change the class of every box of one physical object plus its objects entry. Only parent -> child pairs.
  const ALLOWED = {
    decoration: ['vase'], table: ['side_table', 'desk', 'nightstand'], cabinet: ['nightstand', 'sideboard', 'filing_cabinet'],
    chair: ['office_chair'], armchair: ['office_chair'], television: ['monitor'], small_appliance: ['printer', 'speaker'],
    curtain: ['roller_blind'], radiator: ['towel_radiator'],
  };
  function relabel(id, to) {
    const o = state.objects.find(x => x.id === id); if (!o) throw new Error('unknown object ' + id);
    if (!(ALLOWED[o.class] || []).includes(to)) throw new Error('pair not allowed ' + o.class + '->' + to);
    let n = 0; for (const f of Object.values(state.frames)) for (const b of f.boxes) if (b.instance_id === id) { b.class = to; n++; }
    o.class = to; return n;
  }

  // Turn kept suggestions (k#j ids from the LAST candidates() call) into accepted boxes of one new object.
  // May be called several times (one call per new object and class); other suggestions are left for clearPending().
  function applyCandidates(keep, objectId, cls) {
    let moved = 0;
    for (const key of keep) {  // validate everything first, so a bad id changes nothing
      const k = key.split('#')[0], pid = candPid[key]; if (!pid) throw new Error('unknown candidate ' + key);
      const p = (state.frames[k].pending_boxes || []).find(x => x.id === pid);
      if (!p) throw new Error('suggestion already used ' + key);
      if (p.class !== cls) throw new Error('class mismatch ' + key);
    }
    if (keep.length && !state.objects.find(o => o.id === objectId)) state.objects.push({ id: objectId, class: cls });
    for (const key of keep) {
      const k = key.split('#')[0], pid = candPid[key], f = state.frames[k];
      const idx = f.pending_boxes.findIndex(p => p.id === pid), p = f.pending_boxes[idx];
      p.instance_id = objectId; p.accepted = true; f.boxes.push(p); f.pending_boxes.splice(idx, 1); moved++;
    }
    return { moved };
  }
  // After applyCandidates for every kept object: clear pending state (call once, last).
  function clearPending() { for (const f of Object.values(state.frames)) { f.pending_boxes = []; f.pending_classes = []; f.new_classes_started = false; } }

  // Last step of a video, only after every decision is saved: two saves (false, then true) and finished.
  async function certifyAndFinish() {
    // Beyond era7, certifying is allowed only with the band-view rule loaded (pass-2 toolkit's assertAllViewed).
    if (classes.length !== 85 && !(window.__E7p2 && window.__E7p2.assertAllViewed)) throw new Error('load era7_pass2_toolkit.js (assertAllViewed) before certifying under ' + classes.length + ' classes');
    if (window.__E7p2 && window.__E7p2.assertAllViewed) window.__E7p2.assertAllViewed();  // pass 2: every frame (and every band of a complex frame) must have been viewed
    for (const k of manifest.keyframes) { const f = state.frames[k]; f.pending_classes = []; f.new_classes_started = false; f.pending_boxes = []; f.reviewed = true; f.exhaustive = false; f.exhaustive_classes = []; }
    state.finished = false; await save();
    const a = await (await fetch('/api/state')).json(); const La = a.labels.labels || a.labels;
    if (Object.values(La.frames).some(f => f.exhaustive)) throw new Error('scope not cleared');
    for (const k of manifest.keyframes) { const f = state.frames[k]; f.exhaustive = true; f.exhaustive_classes = [...classes]; }
    await save(); state.finished = true; await save();
    const b = await (await fetch('/api/state')).json(); const Lb = b.labels.labels || b.labels;
    // The exhaustive count uses the page's class list (85 in era7), reported as exhaustive<N>.
    return { finished: Lb.finished, frames: Object.keys(Lb.frames).length, ['exhaustive' + classes.length]: Object.values(Lb.frames).filter(f => f.exhaustive && (f.exhaustive_classes || []).length === classes.length).length, pending: Object.values(Lb.frames).reduce((n, f) => n + (f.pending_boxes || []).length, 0), revision: b.revision };
  }

  window.__E7 = { PAR, objIndex, candidates, sheet, hide, relabel, applyCandidates, clearPending, certifyAndFinish, ALLOWED };
  return Object.keys(window.__E7);
})();
