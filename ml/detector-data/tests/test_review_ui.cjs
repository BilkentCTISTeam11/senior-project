// DOM simulation with synthetic numbers only. No browser automation and no image decoding.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const elements = new Map();
class Element {
  constructor(){this.value='';this.children=[];this.checked=false;this.disabled=false;this.hidden=false;}
  add(value){this.children.push(value);if(!this.value)this.value=value.value;}
  append(value){this.children.push(value);}
  replaceChildren(){this.children=[];this.value='';}
  click(){return this.onclick?.();}
  dispatchEvent(event){return this['on'+event.type]?.(event);}
  getBoundingClientRect(){return {left:0,top:0,width:100,height:80};}
  setPointerCapture(){}
  getContext(){return new Proxy({}, {get:(_, key)=>key==='measureText'?()=>({width:20}):()=>{},set:()=>true});}
}
const document={hidden:false,getElementById(id){if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},createElement(){return new Element();},addEventListener(){}};
const manifest={frames:[{id:'test',file:'synthetic.jpg',width:100,height:80,time_s:0}],keyframes:['test']};
const labels={schema_version:1,inventory_done:false,finished:false,objects:[],timing:{inventory_seconds:0,labelling_seconds:0},frames:{test:{reviewed:false,exhaustive:false,exhaustive_classes:[],ignore_regions:[],boxes:[{id:'b1',class:'mirror',box:[1,2,40,50],instance_id:null,ignore:false,accepted:false,origin:'teacher',provenance:[]}]}}};
let revision=0,latest;
const context=vm.createContext({document,window:{addEventListener(){}},Image:class{constructor(){this.complete=false;this.naturalWidth=0;}set src(value){this.source=value;/* No pixels are loaded. */}},Option:class{constructor(label,value){this.label=label;this.value=value;}},Event:class{constructor(type){this.type=type;}},crypto,structuredClone,Date,console,confirm:()=>true,setTimeout:()=>123,clearTimeout(){},setInterval(){},fetch:async(path,options)=>{if(path==='/api/state')return{ok:true,json:async()=>({manifest,classes:['mirror','refrigerator','radiator','water_dispenser'],token:'synthetic',revision,labels:structuredClone(labels)})};const body=JSON.parse(options.body);assert.equal(body.revision,revision);if(path==='/api/drop'){delete latest.frames[body.frame_id];manifest.keyframes=[];manifest.frames=[];return{ok:true,json:async()=>({revision:++revision,labels:structuredClone(latest),manifest:structuredClone(manifest)})};}latest=body.labels;return{ok:true,json:async()=>({revision:++revision})};}});
const source=fs.readFileSync(path.join(__dirname,'../src/renoda_data/review.html'),'utf8').split('<script>')[1].split('</script>')[0];
vm.runInContext(source,context);
const code=source=>vm.runInContext(source,context);
const el=id=>document.getElementById(id);
async function main(){
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(code('state.inventory_done'),false);
  el('objectId').value='mirror_1';el('objectClass').value='mirror';el('addObject').click();
  assert.equal(code('state.objects.length'),1);
  await el('start').click();
  code('selected=0;render()');
  el('accept').click();assert.equal(code('box().accepted'),false);
  el('instance').value='mirror_1';el('instance').onchange();el('accept').click();
  assert.equal(code('box().accepted'),true);
  await el('complete').click();assert.equal(code('current().reviewed'),true);
  el('exhaustive').checked=true;el('exhaustive').onchange();assert.equal(code('current().exhaustive'),true);assert.equal(code('current().exhaustive_classes.length'),4);
  el('draw').click();el('canvas').onpointerdown({clientX:50,clientY:10,pointerId:1});el('canvas').onpointerup({clientX:90,clientY:70,pointerId:1});
  assert.equal(code('current().boxes.length'),2);assert.equal(code('current().reviewed'),false);assert.equal(code('current().exhaustive'),false);assert.equal(code('current().exhaustive_classes.length'),0);
  el('clear').click();assert.equal(code('current().boxes.length'),2);code('selected=1;render()');
  el('boxClass').value='refrigerator';el('boxClass').onchange();assert.equal(code('box().class'),'refrigerator');
  el('ignore').checked=true;el('ignore').onchange();el('accept').click();
  assert.equal(code('box().accepted'),true);
  await el('complete').click();await el('finish').click();
  assert.equal(latest.finished,true);assert.equal(latest.frames.test.boxes[0].instance_id,'mirror_1');
  assert.equal(latest.frames.test.boxes[1].ignore,true);
  el('delete').click();assert.equal(code('current().boxes.length'),1);assert.equal(code('state.finished'),false);
  await el('save').click();assert.equal(latest.frames.test.boxes.length,1);
  code('current().reviewed=true;current().pending_classes=["radiator","water_dispenser"];current().pending_boxes=[{id:"new-only",class:"radiator",box:[2,2,20,30],instance_id:null,ignore:false,accepted:false,origin:"teacher",provenance:[]}];render()');
  const originalBoxes=code('JSON.stringify(current().boxes)');
  assert.equal(code('current().reviewed'),true);
  await el('finish').click();assert.equal(code('state.finished'),false);
  el('newClasses').click();assert.equal(code('current().boxes.length'),2);assert.equal(code('current().reviewed'),false);
  assert.equal(code('JSON.stringify(current().boxes.slice(0,1))'),originalBoxes);
  code('selected=1;render()');el('ignore').checked=true;el('ignore').onchange();el('accept').click();
  await el('complete').click();assert.equal(code('current().pending_classes.length'),0);
  await el('finish').click();assert.equal(latest.finished,true);
  el('drawRegion').click();el('canvas').onpointerdown({clientX:10,clientY:10,pointerId:2});el('canvas').onpointerup({clientX:30,clientY:30,pointerId:2});assert.equal(code('current().ignore_regions.length'),1);assert.equal(code('current().exhaustive'),false);
  el('dropReason').value='person';await el('dropFrame').click();assert.equal(code('manifest.keyframes.length'),0);assert.equal(code('Object.keys(state.frames).length'),0);
  console.log('synthetic_review_ui_accept_delete_relabel_draw_ids_ignore_exhaustive_regions_drop_finish_passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
