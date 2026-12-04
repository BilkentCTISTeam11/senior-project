import { aabbOf, doorSwingPolygon, footprintCorners, footprintOf, placedItemRotationY, swingArc, wallsOf, type ProductDims } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import type { BenchResult } from './run';
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const poly = (points: readonly (readonly number[])[]) => points.map((p) => p.join(',')).join(' ');
export function svg(result: Pick<BenchResult, 'id' | 'products' | 'room'>, scene: SceneDocument, index: string): string {
  const box = aabbOf(result.room.floorPolygon), products = new Map(result.products), walls = wallsOf(result.room.floorPolygon);
  const items = [...scene.items].sort((a, b) => Number(products.get(b.productId)?.categorySlug === 'hali') - Number(products.get(a.productId)?.categorySlug === 'hali'));
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(result.id)} floor plan" viewBox="${box.minX - 0.9} ${box.minZ - 0.9} ${box.maxX - box.minX + 1.8} ${box.maxZ - box.minZ + 1.8}">
  <defs><marker id="ar-${index}" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0,0 L5,2.5 L0,5" fill="#193c2b"/></marker></defs>
  <polygon points="${poly(result.room.floorPolygon)}" fill="#faf8f2" stroke="#333" stroke-width="0.06"/>
  ${result.room.openings.map((o) => {
    const wall = walls[o.wallIndex]!;
    const a = [wall.start[0] + wall.dir[0] * o.offset, wall.start[1] + wall.dir[1] * o.offset];
    const b = [a[0]! + wall.dir[0] * o.width, a[1]! + wall.dir[1] * o.width];
    const arc = doorSwingPolygon(result.room.floorPolygon, o, 24) ?? (o.swing.startsWith('OUTWARD') ? swingArc(wall, o, [-wall.inwardNormal[0], -wall.inwardNormal[1]], 24) : null);
    return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="white" stroke-width="0.13"/><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${o.type === 'WINDOW' ? '#35a2c3' : '#bd7e27'}" stroke-width="0.025"/>
      ${arc ? `<polygon points="${poly(arc)}" fill="#e6ad46" fill-opacity="0.2" stroke="#bd7e27" stroke-width="0.012" stroke-dasharray="0.04 0.04"/>` : ''}
      ${o.id === 'balcony' ? `<text x="${(a[0]! + b[0]!) / 2}" y="${(a[1]! + b[1]!) / 2 - 0.08}" font-size="0.1" text-anchor="middle">BALCONY</text>` : ''}`;
  }).join('')}
  ${items.map((i) => {
    const d: ProductDims | undefined = products.get(i.productId); if (!d) return '';
    const rug = d.categorySlug === 'hali', angle = placedItemRotationY(i, result.room.floorPolygon);
    const colour = rug ? '#cfad75' : /kanepe|berjer|koltuk|sandalye/.test(d.categorySlug ?? '') ? '#7e9d83' : '#a4b1c5';
    return `<g><title>${esc(i.id)} · ${esc(i.productId)} · ${d.width} × ${d.depth} m</title><polygon points="${poly(footprintCorners(footprintOf(i, d, result.room.floorPolygon)))}" fill="${colour}" fill-opacity="${rug ? '.25' : '.8'}" stroke="#56645a" stroke-width=".012"/>
      <text x="${i.position.x}" y="${i.position.z - .025}" text-anchor="middle" font-size=".12">${esc(d.categorySlug)}</text><text x="${i.position.x}" y="${i.position.z + .09}" text-anchor="middle" font-size=".065">${esc(i.id)}</text>
      ${rug ? '' : `<line x1="${i.position.x}" y1="${i.position.z + .14}" x2="${i.position.x + Math.sin(angle) * .32}" y2="${i.position.z + Math.cos(angle) * .32}" stroke="#193c2b" stroke-width=".016" marker-end="url(#ar-${index})"/>`}</g>`;
  }).join('')}</svg>`;
}
export function renderSheet(runId: string, results: BenchResult[]): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Placement baseline ${esc(runId)}</title>
  <style>body{font:15px system-ui;margin:24px;background:#f1f1eb;color:#26382e}header{position:sticky;top:0;background:#f1f1eb;padding:12px 0;z-index:1}article{background:white;border:1px solid #d6dbd4;border-radius:12px;padding:20px;margin:20px 0}.plans{display:flex;gap:16px}.plan{flex:1;min-width:0}svg{display:block;width:100%;height:520px}.pass{color:#176037}.fail{color:#a8272e}select,button,textarea,input{padding:10px;font:inherit}textarea,input{display:block;width:100%;box-sizing:border-box;margin:4px 0}pre{white-space:pre-wrap;max-height:450px;overflow:auto}li{margin:5px 0}@media(max-width:700px){.plans{display:block}}</style>
  <header><h1>Placement baseline · ${esc(runId)}</h1><p>Offline scripted model, real pipeline. No paid calls. Ratings are held in this page only; download before closing.</p><button id="download">Download ratings JSON</button></header>
  ${results.map((r, n) => `<article><h2>${esc(r.id)} · ${esc(r.roomType)}${(r as { heldout?: boolean }).heldout ? ' · <b>held-out</b>' : ''} · <span class="${r.measurements.passed ? 'pass' : 'fail'}">${r.measurements.passed ? 'PASS' : 'FAIL'}</span></h2>
    <p>${esc(r.failure ?? 'Proposal completed')} · placed ${(r.measurements.metrics.placedRatio * 100).toFixed(0)}% · path ${r.measurements.metrics.walkwayWidthM.toFixed(1)} m · unplaced ${r.unplaced.length}</p>
    ${(() => { const seating = (r as { seating?: { outcome: string; intent: string; fallbackReason?: string; reasons: string[]; candidates?: { rank: number; archetype: string; score: number }[] } }).seating;
      return seating ? `<p>Seating (AI-29): <b>${esc(seating.outcome)}</b> · intent ${esc(seating.intent)}${seating.fallbackReason ? ` · fallback ${esc(seating.fallbackReason)}` : ''}${seating.reasons.length ? ` · reasons ${esc(seating.reasons.join(', '))}` : ''}${seating.candidates?.length ? ` · top candidates ${esc(seating.candidates.slice(0, 3).map((c) => `#${c.rank} ${c.archetype} ${c.score}`).join('; '))}` : ''}</p>` : ''; })()}
    ${r.rules?.length ? `<section><h3>Design rules (AI-31)</h3><ul>${r.rules.filter((x) => x.status !== 'n/a').map((x) => `<li><b>${esc(x.id)}</b> · ${esc(x.mode)} · ${esc(x.status)}${x.cost ? ` · cost ${x.cost.toFixed(2)}` : ''}${x.missing?.length ? ` · missing ${esc(x.missing.join(', '))}` : ''}${x.explain ? `<br>${esc(x.explain)}` : ''}</li>`).join('')}</ul></section>` : ''}
    ${(() => { const rows = (r.unplaced as { itemId?: string | null; category?: string; reason: string; fitReason?: string; explanation?: { code: string; en: string; tr: string } }[]).filter((u) => u.explanation);
      return rows.length ? `<section><h3>Not placed, and why (AI-29 3b)</h3><ul>${rows.map((u) => `<li><b>${esc(u.category ?? u.itemId ?? '')}</b> · ${esc(u.fitReason ?? u.explanation!.code)}<br>EN: ${esc(u.explanation!.en)}<br>TR: ${esc(u.explanation!.tr)}</li>`).join('')}</ul></section>` : ''; })()}
    <div class="plans"><div class="plan"><h3>Input</h3>${svg(r, r.inputScene, `${n}-input`)}</div><div class="plan"><h3>Result</h3>${svg(r, r.finalScene, `${n}-result`)}</div>${r.reference ? `<div class="plan"><h3>Owner reference (unmodified)</h3>${svg(r, r.reference.scene, `${n}-reference`)}</div>` : ''}</div>
    <ul>${Object.entries(r.measurements.mandatory).map(([key, ok]) => `<li class="${ok ? 'pass' : 'fail'}">${esc(key)}: ${ok ? 'PASS' : 'FAIL'}</li>`).join('')}</ul>
    <label>Human rating <select data-scene="${esc(r.id)}"><option value="">Not rated</option><option value="direct-use">Direct use</option><option value="small-fix">Small fix</option><option value="unusable">Unusable</option></select></label>
    <label>Reason (optional) <textarea data-reason="${esc(r.id)}" rows="2" placeholder="Why this rating, e.g. the table is far from the kitchen door"></textarea></label>
    <label>Rule ids (optional, comma separated) <input data-rules="${esc(r.id)}" placeholder="dining.servingPath, tv.screenGlare"></label>
    <details><summary>Metrics, unplaced reasons and reference checks</summary><pre>${esc(JSON.stringify({ measurements: r.measurements, unplaced: r.unplaced, reference: r.reference?.measurements }, null, 2))}</pre></details></article>`).join('')}
  <script>const ratings={};document.querySelectorAll('[data-scene]').forEach(s=>s.addEventListener('change',()=>{if(s.value)ratings[s.dataset.scene]=s.value;else delete ratings[s.dataset.scene]}));
const reasons=()=>{const out={};document.querySelectorAll('[data-reason]').forEach(t=>{const text=t.value.trim();if(!text)return;const id=t.dataset.reason;const ruleIds=(document.querySelector('[data-rules="'+id+'"]').value||'').split(',').map(x=>x.trim()).filter(Boolean);out[id]=ruleIds.length?{text,ruleIds}:{text}});return out};
document.getElementById('download').addEventListener('click',()=>{const r=reasons();const blob=new Blob([JSON.stringify({version:1,runId:${JSON.stringify(runId).replace(/</g, '\\u003c')},ratings,...(Object.keys(r).length?{reasons:r}:{})},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='placement-ratings.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});</script></html>`;
}
