const aces=(g)=>{const c=g/0.6;const m=[[0.59719,0.35458,0.04823],[0.07600,0.90834,0.01566],[0.02840,0.13383,0.83777]];
 // grey in: each channel = c
 const v=m.map(r=>r[0]*c+r[1]*c+r[2]*c);
 const f=x=>{const a=x*(x+0.0245786)-0.000090537;const b=x*(0.983729*x+0.432951)+0.238081;return a/b};
 const w=v.map(f);
 const o=[[1.60475,-0.53108,-0.07367],[-0.10208,1.10813,-0.00605],[-0.00327,-0.07276,1.07602]];
 const out=o.map(r=>r[0]*w[0]+r[1]*w[1]+r[2]*w[2]);
 return Math.min(1,Math.max(0,out[1]));};
const srgb=x=>x<=0.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-0.055;
const px=L=>Math.round(255*srgb(aces(L)));
const rad=d=>d*Math.PI/180;
const att=(d,c)=>(1/Math.max(d*d,0.01))*Math.pow(Math.max(0,1-Math.pow(d/c,4)),2);
const albedo=0.6, amb=0.15;
const H=2.58;
const I=5.4;
console.log('ambient only px', px(albedo*amb/Math.PI));
// single spot centre below
let E=I*att(H,6); console.log('E centre',E.toFixed(3),'px',px(albedo*(E+amb)/Math.PI));
// at r from axis
for (const r of [0,1,1.5,2,2.5,3]) {const d=Math.hypot(H,r);const cosT=H/d;const ang=Math.acos(cosT)*180/Math.PI;
 const half=50,pen=0.25; const lo=Math.cos(rad(half)),hi=Math.cos(rad(half*(1-pen)));
 const t=Math.min(1,Math.max(0,(cosT-lo)/(hi-lo)));const s=t*t*(3-2*t);
 const Ef=I*att(d,6)*cosT*s; console.log('r',r,'ang',ang.toFixed(1),'spotAtten',s.toFixed(2),'E',Ef.toFixed(3),'px',px(albedo*(Ef+amb)/Math.PI));}
// grid pitch 1.3 sum at centre between 4 spots (r=0.92)
function grid(pitch,beamHalf,Ispot,pen=0.25,x0=0.5*pitch,z0=0.5*pitch){let sum=0;for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++){const dx=i*pitch-x0,dz=j*pitch-z0;const r=Math.hypot(dx,dz);const d=Math.hypot(H,r);const cosT=H/d;const lo=Math.cos(rad(beamHalf)),hi=Math.cos(rad(beamHalf*(1-pen)));const t=Math.min(1,Math.max(0,(cosT-lo)/(hi-lo)));const s=t*t*(3-2*t);sum+=Ispot*att(d,6)*cosT*s;}return sum;}
for (const [p,h] of [[1.3,50],[1.3,30],[1.3,18],[1.3,7.5]]) {const Ec=grid(p,h,I,0.25,0,0),Em=grid(p,h,I,0.25,p/2,p/2);console.log('pitch',p,'half',h,'E under spot',Ec.toFixed(2),'px',px(albedo*(Ec+amb)/Math.PI),'E between 4',Em.toFixed(2),'px',px(albedo*(Em+amb)/Math.PI));}
// flux-conserving intensity relative to 50deg
for (const h of [7.5,15,18,30,45,50,60]) console.log('half',h,'solid-angle ratio vs 50',((1-Math.cos(rad(50)))/(1-Math.cos(rad(h)))).toFixed(2));
// physical: 1000 lm, beam 100 vs 36
for (const full of [12,36,60,100]) {const sr=2*Math.PI*(1-Math.cos(rad(full/2)));console.log('full',full,'cd',(1000/sr).toFixed(0),'lux@2.4m',(1000/sr/(2.4*2.4)).toFixed(0));}
// radius at floor
for (const half of [7.5,18,30,50]) console.log('half',half,'radius m',(H*Math.tan(rad(half))).toFixed(2));
console.log('---- beam law');
const rad2=rad;
for (const full of [100,60,36,24,12]) { const half=full/2; const ratio=(1-Math.cos(rad(50)))/(1-Math.cos(rad(half)));
 for (const [name,k] of [['flux',1],['sqrt',Math.min(3,Math.sqrt(ratio))]]) { const Ieff = name==='flux'? I*ratio : I*k; const E=Ieff*att(H,6); console.log('full',full,name,'I',Ieff.toFixed(1),'E',E.toFixed(2),'px',px(albedo*(E+amb)/Math.PI),'pool r',(H*Math.tan(rad(half))).toFixed(2)); } }
console.log('---- ambient walls');
for (const a of [0.07,0.15,0.16,0.24]) console.log('ambient',a,'px albedo .6',px(albedo*a/Math.PI),'albedo .8',px(0.8*a/Math.PI));
console.log('att high ceiling 3.4m centre',att(3.38,6).toFixed(3),' cone edge 50deg',att(3.38/Math.cos(rad(50)),6).toFixed(3), 'at 2.58 edge',att(2.58/Math.cos(rad(50)),6).toFixed(3));
// walls: spot 0.6 m from wall, wall point 1m below light
{const r=0.6,dv=1.0,d=Math.hypot(r,dv);const E=I*att(d,6)*(r/d);console.log('wall scallop E',E.toFixed(2),'px',px(albedo*(E+amb)/Math.PI));}
{const r=2.0; for (const dv of [0.5,1,1.68,2.0]){const d=Math.hypot(r,dv);const ang=Math.atan(r/dv)*180/Math.PI;const lo=Math.cos(rad(50)),hi=Math.cos(rad(37.5));const cosT=dv/d;const t=Math.min(1,Math.max(0,(cosT-lo)/(hi-lo)));const s=t*t*(3-2*t);const E=I*att(d,6)*(r/d)*s;console.log('wall 2m away, dv',dv,'ang',ang.toFixed(0),'s',s.toFixed(2),'E',E.toFixed(2),'px',px(albedo*(E+amb)/Math.PI));}}
// merge sqrt
for (const n of [2,3,4]) console.log('merge',n,'sqrt n',Math.sqrt(n).toFixed(2),'of flux n',n,'ratio',(Math.sqrt(n)/n).toFixed(2));
console.log('---- wash');
{const dw=0.5; const yl=2.58; const aim=Math.atan(dw/(yl*0.5))*180/Math.PI; const j=Math.atan(dw/0.25)*180/Math.PI; console.log('axis from nadir',aim.toFixed(1),'junction from nadir',j.toFixed(1),'half',(j-aim+3).toFixed(1));
 const a=45; const ratio=(1-Math.cos(rad(50)))/(1-Math.cos(rad(a))); const boost=Math.min(3,Math.max(0.7,Math.sqrt(ratio)));const Iw=I*boost;console.log('boost',boost.toFixed(2),'I',Iw.toFixed(2));
 for (const dv of [0.5,1,1.5,2.0,2.5]){const d=Math.hypot(dw,dv);const E=Iw*att(d,6)*(dw/d);console.log('wall drop',dv,'E',E.toFixed(2),'px day amb .15',px(albedo*(E+0.15)/Math.PI),'night .07',px(albedo*(E+0.07)/Math.PI));}}
console.log('---- ambient with bounce at night');
for (const a of [0.07,0.16,0.25,0.30]) console.log(a,px(albedo*a/Math.PI));
console.log('merge n^0.75', [2,3,4].map(n=>(Math.pow(n,0.75)/n).toFixed(2)).join(' '));
for (const [d] of [[3.38],[5.26],[4.01],[2.58]]) console.log('cutoff factor at d',d,Math.pow(1-Math.pow(d/6,4),2).toFixed(2), ' with 7.4', Math.pow(1-Math.pow(d/7.4,4),2).toFixed(2));
