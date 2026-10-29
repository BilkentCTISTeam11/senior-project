// DOM simulation with synthetic numbers only. No browser automation and no image decoding.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const elements = new Map();
class EventTarget {
  constructor(){this.listeners=new Map();}
  addEventListener(type,fn,options){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push({fn,options});}
  dispatchEvent(event){for(const {fn} of this.listeners.get(event.type)||[])fn(event);return this['on'+event.type]?.(event);}
}
class Element extends EventTarget {
  constructor(id='',tagName='BUTTON'){super();Object.assign(this,{id,tagName,value:'',children:[],style:{},checked:false,disabled:false,hidden:false,_scrollLeft:0,_scrollTop:0});}
  add(value){this.children.push(value);if(!this.value)this.value=value.value;}
  append(...values){for(const value of values){this.children.push(value);if(typeof value==='object')value.parentElement=this;}}
  replaceChildren(){this.children=[];this.value='';}
  click(){if(!this.disabled)return this.onclick?.();}
  get clientWidth(){return this.id==='frameColumn'?Math.round(columnWidth):this.id==='viewport'?columnWidth:this.id==='boxes'?350:100;}
  get clientHeight(){return this.id==='viewport'?Math.min(0.72*window.innerHeight,parseFloat(el('canvas').style.height)||80):this.id==='boxes'?50:80;}
  get scrollWidth(){return this.id==='viewport'?Math.max(this.clientWidth,parseFloat(el('canvas').style.width)||0):this.clientWidth;}
  get scrollHeight(){return this.id==='viewport'?Math.max(this.clientHeight,parseFloat(el('canvas').style.height)||0):this.id==='boxes'?this.children.length*40:this.clientHeight;}
  get scrollLeft(){return this._scrollLeft;}
  set scrollLeft(value){this._scrollLeft=Math.max(0,Math.min(value,this.scrollWidth-this.clientWidth));}
  get scrollTop(){return this._scrollTop;}
  set scrollTop(value){this._scrollTop=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight));}
  getBoundingClientRect(){
    let left=0,top=0,width=this.clientWidth,height=this.clientHeight;
    if(this.id==='frameColumn')width=columnWidth;
    if(this.id==='canvas'){width=parseFloat(this.style.width)||100;height=parseFloat(this.style.height)||80;left=Math.max(0,(columnWidth-width)/2)-el('viewport').scrollLeft;top=-el('viewport').scrollTop;}
    if(this.parentElement?.id==='boxes'){top=this.parentElement.children.indexOf(this)*40-this.parentElement.scrollTop;height=40;}
    return {left,top,width,height,right:left+width,bottom:top+height};
  }
  scrollIntoView(){throw new Error('Page scrolling is forbidden');}
  focus(){throw new Error('Programmatic focus is forbidden');}
  setPointerCapture(){}
  getContext(){return new Proxy({}, {get:(_, key)=>key==='measureText'?()=>({width:20}):()=>{},set:()=>true});}
}
const document=Object.assign(new EventTarget(),{hidden:false,getElementById(id){if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);},createElement(tagName){return new Element('',tagName.toUpperCase());}});
let columnWidth=100;
const window=Object.assign(new EventTarget(),{innerHeight:800});
const manifest={frames:[{id:'test',file:'synthetic.jpg',width:100,height:80,time_s:0}],keyframes:['test']};
const labels={schema_version:1,inventory_done:false,finished:false,objects:[],timing:{inventory_seconds:0,labelling_seconds:0},frames:{test:{reviewed:false,exhaustive:false,exhaustive_classes:[],ignore_regions:[],boxes:[{id:'b1',class:'mirror',box:[1,2,40,50],instance_id:null,ignore:false,accepted:false,origin:'teacher',provenance:[]}]}}};
let revision=0,latest,fetchFailure=null,releaseSave=null,holdSave=false,fakeNow=0,intervalCallback,scheduledSave=null,promptValue='',confirmResult=true,confirmCalls=0,dropCalls=0;
class FakeDate extends Date {static now(){return fakeNow;}}
const context=vm.createContext({document,window,Image:class{constructor(){this.complete=false;this.naturalWidth=0;}set src(value){this.source=value;/* No pixels are loaded. */}},Option:class{constructor(label,value){this.label=label;this.value=value;}},Event:class{constructor(type){this.type=type;}},crypto,structuredClone,Date:FakeDate,console,confirm:()=>{confirmCalls++;return confirmResult;},prompt:()=>promptValue,setTimeout:fn=>{scheduledSave=fn;return 123;},clearTimeout(){scheduledSave=null;},setInterval:fn=>{intervalCallback=fn;},fetch:async(path,options)=>{
  if(path==='/api/state')return{ok:true,json:async()=>({manifest,classes:['mirror','refrigerator','radiator','water_dispenser'],token:'synthetic',revision,labels:structuredClone(labels)})};
  const body=JSON.parse(options.body);assert.equal(body.revision,revision);
  if(holdSave){holdSave=false;await new Promise(resolve=>releaseSave=resolve);}
  if(fetchFailure==='network')throw new Error('Synthetic network error');
  if(fetchFailure==='http')return{ok:false};
  if(fetchFailure==='json')return{ok:true,json:async()=>{throw new Error('Synthetic JSON error');}};
  if(path==='/api/drop'){dropCalls++;delete latest.frames[body.frame_id];manifest.keyframes=[];manifest.frames=[];return{ok:true,json:async()=>({revision:++revision,labels:structuredClone(latest),manifest:structuredClone(manifest)})};}
  latest=body.labels;return{ok:true,json:async()=>({revision:++revision})};
}});
const html=fs.readFileSync(path.join(__dirname,'../src/renoda_data/review.html'),'utf8');
const source=html.split('<script>')[1].split('</script>')[0];
vm.runInContext(source,context);
const code=source=>vm.runInContext(source,context);
const el=id=>document.getElementById(id);
function event(type,fields={}){return {type,target:{tagName:'BODY'},key:'',prevented:false,preventDefault(){this.prevented=true;},...fields};}
function key(key,fields={}){const e=event('keydown',{key,...fields});document.dispatchEvent(e);return e;}
function wheel(deltaY,fields={}){const e=event('wheel',{clientX:50,clientY:40,deltaY,deltaMode:0,...fields});el('viewport').dispatchEvent(e);return e;}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function toolbarTests(){
  const toolbar=html.match(/<div id="shortcutToolbar"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(toolbar,'A toolbar must exist');assert.match(toolbar[0],/role="toolbar"/);assert.match(toolbar[0],/aria-label="[^"]+"/);
  assert.ok(html.indexOf('id="frameColumn"')<toolbar.index&&toolbar.index<html.indexOf('id="viewport"'));
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(new Set(ids).size,ids.length,'HTML ids must be unique');
  for(const label of ['◀ Prev (P)','Next (N) ▶','Draw box (D)','Ignore region (R)','Accept (A)','Ignore (I)','Background (B)','Labels (L)','Delete (⌫)','↑ Prev box','↓ Next box','Fit (0)','Save (⌘S)','Drop frame (X)'])assert.ok(toolbar[1].includes(label),label);
  for(const id of ['zoomOut','zoomIn','zoomFit','zoomLabel'])assert.ok(toolbar[1].includes('id="'+id+'"'));
  const snapshot=code('JSON.stringify(state)'),oldIndex=code('index');
  function reset(){code('state=JSON.parse('+JSON.stringify(snapshot)+');index='+oldIndex+';selected=-1;drawing=false;regionDrawing=false;startPoint=null;z=1;render();applyZoom()');el('setChoice').value='on';el('showLabels').checked=true;el('autoId').checked=false;}
  const selectedButtons=['tbAccept','tbIgnore','tbBackground','tbDelete'];
  for(const id of selectedButtons)assert.equal(el(id).disabled,true,id);
  assert.equal(el('tbPrev').disabled,el('prev').disabled);assert.equal(el('tbNext').disabled,el('next').disabled);
  // Each equivalent shortcut starts from the same synthetic state; focus remains on a button.
  for(const [id,shortcut,setup,probe] of [
    ['tbDraw','d','', 'drawing'],['tbRegion','r','', 'drawing&&regionDrawing'],
    ['tbAccept','a','selected=0;current().boxes[0].ignore=true;current().boxes[0].accepted=false;render()', 'box().accepted'],
    ['tbIgnore','i','selected=0;render()', 'box().ignore'],
    ['tbBackground','b',"selected=0;render();$('autoId').checked=true", "[box().instance_id,$('setChoice').value]"],
    ['tbLabels','l','', "$('showLabels').checked"],
    ['tbDelete','Backspace','selected=0;render()', 'current().boxes.length'],
    ['tbPrevBox','ArrowUp','', 'selected'],['tbNextBox','ArrowDown','', 'selected'],
    ['zoomIn','+','', 'z'],['zoomOut','-','z=3;applyZoom()', 'z'],['zoomFit','0','z=3;applyZoom()', 'z']
  ]){
    reset();if(setup)code(setup);const before=code('JSON.stringify('+probe+')');
    assert.equal(el(id).disabled,false,id);await el(id).click();const actual=code('JSON.stringify('+probe+')');assert.notEqual(actual,before,id);
    reset();if(setup)code(setup);key(shortcut,{target:{tagName:'BUTTON'}});assert.equal(code('JSON.stringify('+probe+')'),actual,id+' matches key');
  }
  reset();code('selected=0;render()');for(const id of selectedButtons)assert.equal(el(id).disabled,false,id);
  code('current().boxes=[];selected=-1;render()');for(const id of [...selectedButtons,'tbPrevBox','tbNextBox'])assert.equal(el(id).disabled,true,id);
  for(const id of ['tbPrevBox','tbNextBox'])el(id).click();assert.equal(code('selected'),-1);
  reset();code('selected=0;render()');el('tbDraw').click();el('canvas').onpointerdown({clientX:5,clientY:5,pointerId:12});
  for(const id of ['tbPrevBox','tbNextBox'])assert.equal(el(id).disabled,true,id+' during drag');
  el('tbNextBox').click();assert.equal(code('selected'),0);el('canvas').onpointercancel();
  for(const id of ['tbPrevBox','tbNextBox'])assert.equal(el(id).disabled,false,id+' after cancel');
  reset();assert.equal(el('zoomOut').disabled,true);assert.equal(el('zoomFit').disabled,true);code('z=6;applyZoom()');assert.equal(el('zoomIn').disabled,true);
  // Navigation keeps the old save-before-move path and existing button guards.
  reset();code('manifest.frames.push({id:"toolbar-second",file:"synthetic-toolbar.jpg",width:100,height:80,time_s:1});manifest.keyframes.push("toolbar-second");state.frames["toolbar-second"]=structuredClone(current());render()');
  assert.equal(el('tbPrev').disabled,true);assert.equal(el('tbNext').disabled,false);
  await el('tbNext').click();assert.equal(code('index'),1);assert.equal(el('tbNext').disabled,true);assert.equal(el('tbPrev').disabled,false);
  await el('tbPrev').click();assert.equal(code('index'),0);key('n',{target:{tagName:'BUTTON'}});await tick();assert.equal(code('index'),1);key('p',{target:{tagName:'BUTTON'}});await tick();assert.equal(code('index'),0);
  code('manifest.keyframes.pop();manifest.frames.pop();delete state.frames["toolbar-second"]');reset();
  await el('tbSave').click();assert.match(el('saveNowStatus').textContent,/^Saved\./);
  fetchFailure='network';await el('tbSave').click();assert.equal(el('saveNowStatus').className,'error');fetchFailure=null;
  // Both X paths retain the exact privacy confirmation and honour cancellation.
  confirmResult=false;const confirmations=confirmCalls,drops=dropCalls;
  await el('tbDrop').click();key('x',{target:{tagName:'BUTTON'}});await tick();
  assert.equal(confirmCalls,confirmations+2);assert.equal(dropCalls,drops);assert.equal(code('manifest.keyframes.length'),1);confirmResult=true;
  reset();const dropManifest=structuredClone(manifest),keyDropCalls=dropCalls;
  key('x',{target:{tagName:'BUTTON'}});await tick();assert.equal(code('manifest.keyframes.length'),0);assert.equal(code('Object.keys(state.frames).length'),0);assert.equal(dropCalls,keyDropCalls+1);
  Object.assign(manifest,dropManifest);code('manifest=JSON.parse('+JSON.stringify(JSON.stringify(dropManifest))+')');reset();
}
async function main(){
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(code('state.inventory_done'),false);
  for(const shortcut of ['Backspace','Delete','ArrowDown','ArrowUp','+','0'])assert.equal(key(shortcut).prevented,false);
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
  // Zoom never changes the bitmap, label font, or image coordinate mapping.
  assert.equal(el('viewport').listeners.get('wheel')[0].options.passive,false);
  assert.equal(code('z'),1);assert.equal(el('canvas').style.width,'100px');
  assert.equal(el('zoomLabel').textContent,'Fit');assert.equal(el('zoomOut').disabled,true);assert.equal(el('zoomFit').disabled,true);
  assert.equal(key('+',{ctrlKey:true}).prevented,false);assert.equal(code('z'),1);
  for(const modifiers of [{metaKey:true},{altKey:true}])for(const shortcut of ['+','=','-','0']){assert.equal(key(shortcut,modifiers).prevented,false);assert.equal(code('z'),1);}
  for(let i=0;i<20;i++)el('zoomIn').click();
  assert.equal(code('z'),6);assert.equal(el('canvas').style.width,'600px');assert.equal(el('canvas').width,100);assert.equal(el('canvas').height,80);assert.equal(el('zoomIn').disabled,true);
  for(let i=0;i<20;i++)key('-');assert.equal(code('z'),1);
  key('=',{shiftKey:true});assert.equal(code('z'),1.25);key('0');assert.equal(code('z'),1);
  const relativePoint=()=>{const r=el('canvas').getBoundingClientRect();context.pointer={clientX:r.left+r.width*0.35,clientY:r.top+r.height*0.6};return code('JSON.stringify(point(pointer))');};
  const fittedPoint=relativePoint();code('z=3;applyZoom()');assert.equal(relativePoint(),fittedPoint);
  assert.equal(el('canvas').style.width,'300px');assert.equal(el('canvas').style.height,'240px');
  const oldScroll=el('viewport').scrollLeft;assert.equal(wheel(10).prevented,false);assert.equal(code('z'),3);assert.equal(el('viewport').scrollLeft,oldScroll);
  window.innerHeight=200;window.dispatchEvent(event('resize'));
  context.pointer={clientX:60,clientY:40};const anchored=JSON.parse(code('JSON.stringify(point(pointer))'));
  assert.equal(wheel(-20,{ctrlKey:true,clientX:60}).prevented,true);assert.ok(JSON.parse(code('JSON.stringify(point(pointer))')).every((n,i)=>Math.abs(n-anchored[i])<1e-10));
  wheel(-1e6,{ctrlKey:true});assert.equal(code('z'),6);assert.equal(wheel(-10,{metaKey:true}).prevented,true);assert.equal(code('z'),6);
  wheel(1e6,{ctrlKey:true});assert.equal(code('z'),1);
  wheel(-1,{ctrlKey:true,deltaMode:1});const lineZoom=code('z');el('zoomFit').click();wheel(-16,{ctrlKey:true});assert.equal(code('z'),lineZoom);
  el('zoomFit').click();wheel(-1,{ctrlKey:true,deltaMode:2});const pageZoom=code('z');el('zoomFit').click();wheel(-el('viewport').clientHeight,{ctrlKey:true});assert.equal(code('z'),pageZoom);
  el('zoomFit').click();code('z=3;applyZoom()');
  for(const [type,scale] of [['gesturestart',1],['gesturechange',1.2],['gesturechange',1.4],['gestureend',1.4]]){const e=event(type,{scale,clientX:50,clientY:40});el('viewport').dispatchEvent(e);assert.equal(e.prevented,true);}
  assert.ok(Math.abs(code('z')-4.2)<1e-10);
  el('zoomFit').click();assert.equal(el('viewport').scrollLeft,0);assert.equal(el('viewport').scrollTop,0);
  columnWidth=50;window.dispatchEvent(event('resize'));assert.equal(el('canvas').style.width,'50px');assert.equal(el('canvas').style.height,'40px');
  columnWidth=100;window.innerHeight=50;window.dispatchEvent(event('resize'));assert.equal(el('canvas').style.height,'36px');
  // Fractional grid widths and vh limits must fit without rounding into scrollbars.
  columnWidth=50.75;window.innerHeight=800;window.dispatchEvent(event('resize'));
  assert.equal(el('frameColumn').clientWidth,51);assert.equal(el('canvas').style.width,'50px');
  assert.ok(parseFloat(el('canvas').style.width)<=columnWidth);assert.equal(el('viewport').scrollWidth,el('viewport').clientWidth);
  columnWidth=100;window.innerHeight=51;window.dispatchEvent(event('resize'));
  assert.equal(el('canvas').style.height,'36px');assert.ok(parseFloat(el('canvas').style.height)<=0.72*window.innerHeight);
  assert.equal(el('viewport').scrollHeight,el('viewport').clientHeight);
  window.innerHeight=800;window.dispatchEvent(event('resize'));
  // Cursor anchoring also handles the auto margins of a canvas narrower than its column.
  columnWidth=200;window.dispatchEvent(event('resize'));
  context.pointer={clientX:125,clientY:40};const narrowX=code('point(pointer)[0]');
  wheel(-Math.log(3)/0.002,{ctrlKey:true,clientX:125});assert.ok(Math.abs(code('point(pointer)[0]')-narrowX)<1e-10);
  el('zoomFit').click();columnWidth=100;window.dispatchEvent(event('resize'));
  // A new frame keeps both zoom and the normalized viewport centre, even at a new size.
  code('z=3;applyZoom()');el('viewport').scrollLeft=80;
  const centre=()=>{const r=el('canvas').getBoundingClientRect();return (el('viewport').clientWidth/2-r.left)/r.width;};
  const verticalCentre=()=>{const r=el('canvas').getBoundingClientRect();return (el('viewport').clientHeight/2-r.top)/r.height;};
  const beforeCentre=centre(),beforeVerticalCentre=verticalCentre();
  code('manifest.frames.push({id:"second",file:"synthetic-2.jpg",width:200,height:400,time_s:1});manifest.keyframes.push("second");state.frames.second=structuredClone(current());index=1;loadFrame()');
  assert.equal(code('z'),3);assert.ok(Math.abs(centre()-beforeCentre)<1e-10);assert.equal(el('canvas').width,200);assert.ok(Math.abs(verticalCentre()-beforeVerticalCentre)<1e-10);
  code('index=0;loadFrame();manifest.keyframes.pop();manifest.frames.pop();delete state.frames.second');
  // Pointer draw, hit selection, regions and clamping remain in image coordinates when zoomed.
  const drawAt=(a,b)=>{const r=el('canvas').getBoundingClientRect(),m=JSON.parse(code('JSON.stringify(meta())'));const pointer=p=>({clientX:r.left+p[0]*r.width/m.width,clientY:r.top+p[1]*r.height/m.height,pointerId:9});el('canvas').onpointerdown(pointer(a));el('canvas').onpointermove(pointer(b));el('canvas').onpointerup(pointer(b));};
  const boxesBefore=code('JSON.stringify(current().boxes)');
  el('draw').click();drawAt([10,10],[30,30]);assert.equal(code('JSON.stringify(box().box)'),'[10,10,30,30]');
  drawAt([15,15],[15,15]);assert.equal(code('selected'),code('current().boxes.length-1'));
  el('drawRegion').click();drawAt([-10,-10],[30,30]);assert.equal(code('JSON.stringify(current().ignore_regions.at(-1))'),'[0,0,30,30]');
  code('current().boxes='+boxesBefore+';selected=-1;render()');
  // Arrow selection only scrolls the list and (when zoomed) its image viewport.
  const count=code('current().boxes.length');
  assert.equal(key('ArrowDown').prevented,true);assert.equal(code('selected'),0);
  key('ArrowDown');assert.equal(code('selected'),1);key('ArrowDown');assert.equal(code('selected'),count-1);
  assert.ok(el('boxes').scrollTop>0);key('ArrowUp');assert.equal(code('selected'),0);key('ArrowUp');assert.equal(code('selected'),0);
  code('selected=-1');key('ArrowUp');assert.equal(code('selected'),count-1);
  for(const tagName of ['INPUT','SELECT','TEXTAREA'])for(const shortcut of ['Backspace','Delete','ArrowDown','ArrowUp','+'])assert.equal(key(shortcut,{target:{tagName}}).prevented,false);
  for(const modifiers of [{ctrlKey:true},{metaKey:true},{altKey:true}])for(const shortcut of ['Backspace','Delete','ArrowDown','ArrowUp'])assert.equal(key(shortcut,modifiers).prevented,false);
  code('startPoint=[1,1]');assert.equal(key('ArrowUp').prevented,false);assert.equal(code('selected'),count-1);code('startPoint=null');
  assert.equal(key('ArrowLeft').prevented,false);assert.equal(key('ArrowRight').prevented,false);
  code('current().boxes=[];selected=-1;render()');assert.equal(key('ArrowDown').prevented,true);key('ArrowUp');assert.equal(code('selected'),-1);
  code('current().boxes='+boxesBefore+';selected=-1;render()');
  el('zoomFit').click();const fitScroll=el('viewport').scrollTop;key('ArrowDown');assert.equal(el('viewport').scrollTop,fitScroll);
  code('current().boxes[0].box=[80,60,95,75];z=6;applyZoom();selected=-1;render()');el('viewport').scrollLeft=0;
  key('ArrowDown');assert.ok(el('viewport').scrollLeft>0);const visibleScroll=el('viewport').scrollLeft;key('ArrowDown');key('ArrowUp');assert.equal(el('viewport').scrollLeft,visibleScroll);
  assert.equal(key('Backspace',{target:{tagName:'BUTTON'}}).prevented,true);assert.equal(code('current().boxes.length'),count-1);
  code('selected=0;render()');assert.equal(key('Delete').prevented,true);assert.equal(code('current().boxes.length'),0);assert.equal(key('Backspace').prevented,false);
  code('current().boxes='+boxesBefore+';selected=-1;render()');
  // Explicit save observes HTTP/network/JSON rejection; unrelated failed autosaves clear its status.
  await el('save').click();assert.match(el('saveNowStatus').textContent,/^Saved\. Labels and backup are on the server\. · /);assert.equal(el('saveNowStatus').className,'');
  const savedRevision=revision;fetchFailure='http';await code('save().catch(()=>{})');assert.equal(el('saveNowStatus').textContent,'');assert.equal(revision,savedRevision);
  for(const failure of ['http','network','json']){fetchFailure=failure;await el('save').click();assert.equal(el('saveNowStatus').textContent,'Save failed. Keep this page open and retry; changes remain in this tab.');assert.equal(el('saveNowStatus').className,'error');assert.equal(revision,savedRevision);}
  code('changed()');assert.equal(el('saveNowStatus').textContent,'');assert.equal(el('saveNowStatus').className,'');
  fetchFailure=null;await el('save').click();code('changed()');assert.equal(el('saveNowStatus').textContent,'');
  // Activity-only ticks schedule autosaves without clearing success or advancing local edits.
  await el('save').click();const savedStatus=el('saveNowStatus').textContent,generation=code('editGeneration');
  fakeNow=30000;intervalCallback();assert.equal(code('state.timing.labelling_seconds'),30);
  assert.equal(el('saveNowStatus').textContent,savedStatus);assert.equal(code('editGeneration'),generation);
  assert.equal(typeof scheduledSave,'function');await scheduledSave();assert.equal(el('saveNowStatus').textContent,savedStatus);
  code('changed()');assert.equal(el('saveNowStatus').textContent,'');const inFlightGeneration=code('editGeneration');
  holdSave=true;const tickInFlight=el('save').click();await tick();fakeNow=60000;intervalCallback();
  assert.equal(code('state.timing.labelling_seconds'),60);assert.equal(code('editGeneration'),inFlightGeneration);assert.equal(typeof scheduledSave,'function');const timedSave=scheduledSave();
  releaseSave();await tickInFlight;await timedSave;assert.match(el('saveNowStatus').textContent,/^Saved\./);
  // Each direct local-edit caller still clears explicit-save status and its error class.
  el('objectId').value='unused_1';el('objectClass').value='mirror';el('addObject').click();assert.equal(el('saveNowStatus').textContent,'');
  await el('save').click();promptValue='unused_2';code('renameObject(state.objects.find(o=>o.id==="unused_1"))');assert.equal(el('saveNowStatus').textContent,'');
  await el('save').click();code('deleteObject(state.objects.find(o=>o.id==="unused_2"))');assert.equal(el('saveNowStatus').textContent,'');
  await el('save').click();code('current().reviewed=true');el('exhaustive').checked=true;el('exhaustive').onchange();assert.equal(el('saveNowStatus').textContent,'');
  await el('save').click();await el('complete').click();assert.equal(el('saveNowStatus').textContent,'');
  holdSave=true;const inFlight=el('save').click();await tick();code('changed()');releaseSave();await inFlight;assert.equal(el('saveNowStatus').textContent,'');
  assert.equal(key('s',{metaKey:true,target:{tagName:'INPUT'}}).prevented,true);await tick();assert.match(el('saveNowStatus').textContent,/^Saved\./);
  fetchFailure='network';key('s',{ctrlKey:true});await tick();assert.equal(el('saveNowStatus').className,'error');fetchFailure=null;
  await code('save().catch(()=>{})');assert.equal(el('saveNowStatus').textContent,'Save failed. Keep this page open and retry; changes remain in this tab.');
  fetchFailure='http';await code('save().catch(()=>{})');assert.equal(el('saveNowStatus').textContent,'');assert.equal(el('saveNowStatus').className,'');fetchFailure=null;
  el('zoomFit').click();
  await toolbarTests();
  el('dropReason').value='person';await el('tbDrop').click();assert.equal(code('manifest.keyframes.length'),0);assert.equal(code('Object.keys(state.frames).length'),0);
  assert.equal(key('ArrowDown').prevented,true);assert.equal(key('ArrowUp').prevented,true);assert.equal(code('selected'),-1);
  for(const id of ['tbPrev','tbNext','tbPrevBox','tbNextBox','tbAccept','tbIgnore','tbBackground','tbDelete'])assert.equal(el(id).disabled,true,id+' without frames');
  console.log('synthetic_review_ui_accept_delete_relabel_draw_ids_ignore_exhaustive_regions_drop_finish_zoom_keys_save_status_passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
