// S4.5 Phase D step 2: builds the stripped manifest, contact-sheet.html and review.html in /tmp/renoda-s4-5/visual-eval.
// Reads pairs.json, scene-shas.json and rating-form.json. It never reads answer-key.json (nothing here knows strata or roles).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DOC = join(HERE, '..');
const VE = process.env.VISUAL_EVAL_OUT ?? '/tmp/renoda-s4-5/visual-eval';
const v2 = process.env.VISUAL_EVAL_CATALOGUE === 's51';
if (v2 && !process.env.VISUAL_EVAL_OUT) throw new Error('Use a new output directory for the catalogue render');
const rendering = v2 ? 'S5.1 catalogue proxies v2' : 'S4.5 boxes v1';
const pairs = JSON.parse(readFileSync(join(DOC, 'pairs.json'), 'utf8'));
const shas = JSON.parse(readFileSync(join(DOC, 'scene-shas.json'), 'utf8'));
const form = JSON.parse(readFileSync(join(DOC, 'rating-form.json'), 'utf8'));

const items = pairs.pairs.map((p) => {
  const s = shas.shas[p.id];
  const img = (side) => ({ persp: `pairs/${p.id}-${side}-persp.png`, top: `pairs/${p.id}-${side}-top.png` });
  for (const side of p.kind === 'single' ? ['L'] : ['L', 'R']) for (const v of ['persp', 'top'])
    if (!existsSync(join(VE, `pairs/${p.id}-${side}-${v}.png`))) throw new Error(`missing render ${p.id} ${side} ${v}`);
  return { id: p.id, order: p.order, kind: p.kind, form: p.form, profile: p.profile,
    images: p.kind === 'single' ? { L: img('L') } : { L: img('L'), R: img('R') },
    sceneSha: p.kind === 'single' ? { L: s.left.sceneSha } : { L: s.left.sceneSha, R: s.right.sceneSha } };
});
const manifest = { schemaVersion: 1, source: 'pairs.json (stripped)', pairsJsonSha256: shas.pairsJsonSha256, count: items.length, ...(v2 ? { rendering } : {}), items };
writeFileSync(join(VE, 'manifest.json'), JSON.stringify(manifest, null, 2));

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const css = `body{font:14px/1.4 system-ui,sans-serif;margin:16px;color:#222;background:#fafafa}h1{font-size:18px}.row{display:flex;gap:12px;margin:8px 0}.cell{background:#fff;border:1px solid #ddd;padding:6px}.cell img{display:block;width:100%;height:auto}.cell h4{margin:0 0 4px;font-size:12px;color:#555}`;

// contact sheet: static, order number only (no ids, no labels beyond Layout L / R)
const sheet = items.map((it) => `<section><h1>Item ${it.order}</h1>${it.profile ? `<p><b>Person:</b> ${esc(it.profile.descriptionEn)}</p>` : ''}
${['persp', 'top'].map((v) => `<div class="row">${Object.keys(it.images).map((side) => `<div class="cell" style="width:${it.kind === 'single' ? 48 : 48}%"><h4>${it.kind === 'single' ? 'Layout' : `Layout ${side}`} - ${v === 'persp' ? 'perspective' : 'from above'}</h4><img src="${it.images[side][v]}" loading="lazy"></div>`).join('')}</div>`).join('')}</section>`).join('\n');
writeFileSync(join(VE, 'contact-sheet.html'), `<!doctype html><meta charset="utf-8"><title>Contact sheet</title><style>${css}section{margin-bottom:28px;border-bottom:2px solid #bbb}</style><p>Reference sheet of all items in presentation order. Labels hidden by design. Not for rating.</p>${sheet}`);

// review page: self-contained apart from the images
const embedded = JSON.stringify({ manifest, form }).replace(/</g, '\\u003c');
writeFileSync(join(VE, 'review.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Layout review</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}button{padding:6px 12px;border:1px solid #888;background:#fff;border-radius:4px;cursor:pointer}button.primary{background:#2f5f9e;color:#fff;border-color:#2f5f9e}fieldset{border:1px solid #ddd;margin:8px 0;background:#fff}label{display:inline-block;margin:2px 10px 2px 0}textarea{width:100%;height:60px}.miss{color:#a33}.cell{flex:1;min-width:0}.desc{background:#eef3fa;padding:8px;border-radius:4px}</style></head>
<body>${v2 ? '<p>Catalogue-model proxies were fit to the frozen fixture sizes. An unavailable model is shown as a category box.</p>' : ''}<div id="app"></div>
<script type="application/json" id="data">${embedded}</script>
<script>
(function(){
var D=JSON.parse(document.getElementById('data').textContent), M=D.manifest, F=D.form, KEY='${v2 ? 's51-visual-eval-models-v2' : 's45-visual-eval-v1'}';
var st=JSON.parse(localStorage.getItem(KEY)||'null')||{lang:'en',idx:0,rater:{},ratings:{},started:new Date().toISOString()};
var T={en:{title:'Layout review',item:'Item',of:'of',prev:'Previous',next:'Next',exp:'Export JSON',reset:'Clear my answers',person:'Person described',persp:'perspective',top:'from above',layout:'Layout',about:'Background (optional, self-reported)',code:'Your own code (no name or contact data)',missing:'Unanswered required questions',done:'Complete',saved:'Saved in this browser',confirmReset:'Delete all saved answers in this browser?'},
tr:{title:'Yerleşim değerlendirmesi',item:'Madde',of:'/',prev:'Önceki',next:'Sonraki',exp:'JSON olarak dışa aktar',reset:'Cevaplarımı sil',person:'Anlatılan kişi',persp:'perspektif',top:'yukarıdan',layout:'Yerleşim',about:'Geçmiş (isteğe bağlı, kendi beyanınız)',code:'Kendi seçtiğiniz kod (ad veya iletişim bilgisi girmeyin)',missing:'Cevaplanmamış zorunlu sorular',done:'Tamamlandı',saved:'Bu tarayıcıda kaydedildi',confirmReset:'Bu tarayıcıdaki tüm cevaplar silinsin mi?'}};
function save(){localStorage.setItem(KEY,JSON.stringify(st));}
function el(t,a,c){var e=document.createElement(t);for(var k in a||{})e.setAttribute(k,a[k]);(c||[]).forEach(function(x){e.appendChild(typeof x==='string'?document.createTextNode(x):x);});return e;}
function missing(it){var qs=F.variants[it.form].questions,a=(st.ratings[it.id]||{}).answers||{};return qs.filter(function(q){return q.required&&!a[q.id];}).length;}
function render(){var t=T[st.lang],it=M.items[st.idx],app=document.getElementById('app');app.innerHTML='';
 var bar=el('div',{class:'bar'},[el('b',{},[t.title]),el('span',{},[t.item+' '+(st.idx+1)+' '+t.of+' '+M.count]),
  btn(t.prev,function(){go(-1)}),btn(t.next,function(){go(1)},'primary'),btn('EN / TR',function(){st.lang=st.lang==='en'?'tr':'en';save();render()}),btn(t.exp,exportJson),btn(t.reset,function(){if(confirm(t.confirmReset)){localStorage.removeItem(KEY);location.reload()}}),
  el('span',{},[t.saved+' - '+M.items.filter(function(i){return missing(i)===0}).length+'/'+M.count+' '+t.done])]);app.appendChild(bar);
 if(st.idx===0){var f=el('fieldset',{},[el('legend',{},[t.about])]);F.raterProfile.fields.forEach(function(fl){var cur=st.rater[fl.id]||'';
   if(fl.type==='choice'){fl.options.forEach(function(o){var r=el('input',{type:'radio',name:'r-'+fl.id});r.checked=cur===o;r.onchange=function(){st.rater[fl.id]=o;save()};f.appendChild(el('label',{},[r,o]))});f.appendChild(el('br'))}
   else{var i=el('input',{type:'text',maxlength:'40',placeholder:t.code});i.value=cur;i.oninput=function(){st.rater[fl.id]=i.value;save()};f.appendChild(i)}});app.appendChild(f)}
 if(it.profile)app.appendChild(el('p',{class:'desc'},[el('b',{},[t.person+': ']),st.lang==='en'?it.profile.descriptionEn:it.profile.descriptionTr]));
 ['persp','top'].forEach(function(v){var row=el('div',{class:'row'});Object.keys(it.images).forEach(function(s){row.appendChild(el('div',{class:'cell'},[el('h4',{},[(it.kind==='single'?t.layout:t.layout+' '+s)+' - '+t[v]]),el('img',{src:it.images[s][v],alt:''})]))});app.appendChild(row)});
 var qs=F.variants[it.form].questions,cur=(st.ratings[it.id]||{answers:{}}).answers;
 qs.forEach(function(q){var fs=el('fieldset',{},[el('legend',{},[q.prompt[st.lang]+(q.required?' *':'')])]);
  if(q.type==='choice'){q.options.forEach(function(o){var r=el('input',{type:'radio',name:q.id});r.checked=cur[q.id]===o.value;r.onchange=function(){setA(it,q.id,o.value)};fs.appendChild(el('label',{},[r,o[st.lang]]))})}
  else{var ta=el('textarea',{maxlength:q.maxLength||1000});ta.value=cur[q.id]||'';ta.oninput=function(){setA(it,q.id,ta.value,true)};fs.appendChild(ta)}app.appendChild(fs)});
 var m=missing(it);if(m)app.appendChild(el('p',{class:'miss'},[t.missing+': '+m]));
}
function btn(l,f,c){var b=el('button',c?{class:c}:{},[l]);b.onclick=f;return b}
function setA(it,q,v,quiet){var r=st.ratings[it.id]||(st.ratings[it.id]={answers:{},firstShownAt:new Date().toISOString()});r.answers[q]=v;r.updatedAt=new Date().toISOString();save();if(!quiet)render()}
function go(d){st.idx=Math.max(0,Math.min(M.count-1,st.idx+d));save();render();window.scrollTo(0,0)}
function exportJson(){var out={schemaVersion:1,pairsJsonSha256:M.pairsJsonSha256,exportedAt:new Date().toISOString(),rater:st.rater,language:st.lang,
 ratings:M.items.map(function(it){var r=st.ratings[it.id]||{answers:{}};return {pairId:it.id,order:it.order,sceneSha:it.sceneSha,complete:missing(it)===0,answers:r.answers}})};
 var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)],{type:'application/json'}));a.download='${v2 ? 's51-visual-eval-model-ratings-v2.json' : 's45-visual-eval-ratings.json'}';a.click()}
render();
})();
</script></body></html>`);
console.log(JSON.stringify({ items: items.length, files: ['manifest.json', 'contact-sheet.html', 'review.html'] }));
