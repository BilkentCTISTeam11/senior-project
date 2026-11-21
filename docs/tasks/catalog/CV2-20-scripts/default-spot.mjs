// CV2-20 rev 2: floor pixel under ONE spot for the light colours of a default spot (3000 K, #ffb16e) and of an unmodified fixture
// (#fff2d6), per channel through three r186 ACES (exposure 1) and sRGB. Floor albedo 0.6 grey, ambient 0.15 (day) / 0.07 (night),
// ceiling 2.6 m (light at 2.58 m), 100 deg beam (I = 5.4 cd). Run: node default-spot.mjs
const mul=(m,v)=>[0,1,2].map(i=>m[i][0]*v[0]+m[i][1]*v[1]+m[i][2]*v[2]);
const In=[[0.59719,0.35458,0.04823],[0.07600,0.90834,0.01566],[0.02840,0.13383,0.83777]];
const Out=[[1.60475,-0.53108,-0.07367],[-0.10208,1.10813,-0.00605],[-0.00327,-0.07276,1.07602]];
const fit=v=>v.map(x=>{const a=x*(x+0.0245786)-0.000090537;const b=x*(0.983729*x+0.4329510)+0.238081;return a/b});
const aces=c=>mul(Out,fit(mul(In,c.map(x=>x/0.6)))).map(x=>Math.min(1,Math.max(0,x)));
const enc=x=>255*(x<=0.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-0.055);
const lin=c=>{c/=255;return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4)};
const rgb=h=>[1,3,5].map(i=>lin(parseInt(h.slice(i,i+2),16)));
const Y=c=>0.2126*c[0]+0.7152*c[1]+0.0722*c[2];
const atten=(d,c)=>Math.pow(Math.max(0,1-Math.pow(d/c,4)),2);
const albedo=0.6, d=2.58;
const E=(I)=>I/(d*d)*atten(d,6);
const pix=(I,hex,amb)=>{const c=rgb(hex);const L=c.map(x=>albedo*(E(I)*x+amb)/Math.PI);return aces(L).map(enc).map(Math.round)};
const grey=(I,hex,amb)=>{const l=Y(rgb(hex));return Math.round(enc(aces([1,1,1].map(()=>albedo*(E(I)*l+amb)/Math.PI))[0]))};
console.log('atten at 2.58 m (squared factor):',atten(d,6).toFixed(3),' E for 5.4 cd:',E(5.4).toFixed(3));
for (const [name,hex] of [['white',"#ffffff"],['#fff2d6 (unmodified fixture)','#fff2d6'],['#ffb16e (3000 K, default spot)','#ffb16e']]) {
  console.log(name,'Y',Y(rgb(hex)).toFixed(3));
  for (const [I,label] of [[5.4,'100deg 5.4cd'],[14.6,'36deg 14.6cd']]) for (const [amb,m] of [[0.15,'day'],[0.07,'night']])
    console.log('  ',label,m,'rgb',pix(I,hex,amb).join(','),'luma-proxy',grey(I,hex,amb));
}
const f=Y(rgb('#fff2d6'))/Y(rgb('#ffb16e'));
console.log('luminance-neutral factor 0.896/Y(#ffb16e) =',f.toFixed(2),'; for 2700 K:',(Y(rgb('#fff2d6'))/Y(rgb('#ffa757'))).toFixed(2));
// P3 in day: sealed-room floor with ambient only
console.log('sealed floor day 0.15:',grey(0,'#ffffff',0.15),' day +0.18 -> 0.33:',grey(0,'#ffffff',0.33),' night 0.07:',grey(0,'#ffffff',0.07),' night 0.25:',grey(0,'#ffffff',0.25));
// Rev 3: ceiling (albedo 0.8) under an ambient-only render and with a ceiling-bounce hemisphere term (ground colour only: lights
// downward-facing faces, i.e. the ceiling underside; walls get half, the floor none).
const ceil=(amb)=>Math.round(enc(aces([1,1,1].map(()=>0.8*amb/Math.PI))[0]));
console.log('ceiling px albedo .8: night amb 0.07 ->',ceil(0.07),' day 0.15 ->',ceil(0.15));
for (const b of [0.1,0.2,0.35]) console.log('  + bounce',b,': night',ceil(0.07+b),' day',ceil(0.15+b));
// rough floor-to-ceiling bounce estimate: 6 default spots (Phi = I*2*pi*(1-cos50) ~ 12.1 render-lm each), 20 m2 room, UF 0.5, floor albedo 0.5, F(floor->ceiling) 0.5
const Phi=5.4*2*Math.PI*(1-Math.cos(50*Math.PI/180)); const Eavg=6*Phi*0.5/20; console.log('Phi/spot',Phi.toFixed(1),'E_avg floor',Eavg.toFixed(2),'ceiling bounce irradiance ~',(Eavg*0.5*0.5).toFixed(2));
// Rev 3 (owner: "colour too orange"): kelvinToHex gives the saturated colour an UNADAPTED eye would see. A viewer adapts, so a 3000 K room reads
// "warm white". Partial adaptation: mix the light colour toward white in linear light by w, then keep luminance via the P7 factor.
const mixHex=(h,w)=>{const c=rgb(h).map(x=>x*(1-w)+w);return c};
const kel=(K)=>{const t=Math.max(2000,Math.min(6500,K))/100;let r,g,b;if(t<=66){r=255;g=99.4708025861*Math.log(t)-161.1195681661;b=t<=19?0:138.5177312231*Math.log(t-10)-305.0447927307}else{r=329.698727446*Math.pow(t-60,-0.1332047592);g=288.1221695283*Math.pow(t-60,-0.0755148492);b=255}const c=v=>Math.round(Math.max(0,Math.min(255,v))).toString(16).padStart(2,'0');return '#'+c(r)+c(g)+c(b)};
for (const K of [2700,3000,4000]) for (const w of [0,0.3,0.5]) { const c=mixHex(kel(K),w); const y=Y(c); const f=0.896/y; const floor=aces(c.map(x=>albedo*(E(5.4*f)*x+0.15)/Math.PI)).map(enc).map(Math.round); console.log(K,'w',w,'linear rgb',c.map(x=>x.toFixed(2)).join(','),'Y',y.toFixed(3),'P7 factor',f.toFixed(2),'floor under default spot (with P7) rgb',floor.join(','));}
// Rev 4 (R7): ceiling bounce b = min(0.25, 0.06 * sum(Phi_i) / A_floor), Phi_i = I_i * 2*pi*(1-cos a_i) (render lumens) over ALL ON fixtures.
// Ground-only hemisphere (black sky): lights the ceiling underside fully, walls half, floor not at all.
const flux=(I,a)=>I*2*Math.PI*(1-Math.cos(a*Math.PI/180));
for (const [name,n,A,f] of [['6 default spots, 20 m2',6,20,1],['same with P7+P8 (x1.16)',6,20,1.16],['10 default spots, 30 m2',10,30,1],['10 default spots, 30 m2, P7+P8',10,30,1.16]]) {
  const b=Math.min(0.25,0.06*n*flux(5.4*f,50)/A);
  console.log(name,'b =',b.toFixed(3),'ceiling px night',ceil(0.07+b),'day',ceil(0.15+b),'| wall (half) night',Math.round(enc(aces([1,1,1].map(()=>0.6*(0.07+b/2)/Math.PI))[0])));
}
// Rev 5 (P0 real counts: template 11 spots in 17.08 m2, sealed 6x5 room 20 spots in 30 m2). Flux density sum(Phi)/A is ~8, so k = 0.06 saturated the cap.
// Recomputed with k = 0.03 and cap 0.30 (unsaturated up to a density of 10).
const A_t=4.2*4.5-1.4*1.3;
for (const [name,n,A,f] of [['template 11 spots',11,A_t,1],['sealed 6x5 20 spots',20,30,1],['template P7+P8 x1.16',11,A_t,1.16],['sealed P7+P8 x1.16',20,30,1.16]]) {
  const dens=n*flux(5.4*f,50)/A, b=Math.min(0.30,0.03*dens);
  console.log(name,'density',dens.toFixed(2),'k0.06 ->',Math.min(0.25,0.06*dens).toFixed(2),'| k0.03 cap0.30 b =',b.toFixed(3),'ceiling px (alb .8) night',ceil(0.07+b),'day',ceil(0.15+b));
}
// merged-cone coverage: cone half-angle that still covers a point z below the ceiling that a member (offset d, half-angle a) lights
const tan=(d)=>Math.tan(d*Math.PI/180), atn=(x)=>Math.atan(x)*180/Math.PI;
for (const [n,d] of [['pair',0.65],['quad (1.3 m square)',0.92]]) for (const zmin of [0.5,0.7,1.0]) console.log(n,'d',d,'zmin',zmin,'needed half-angle',atn(tan(50)+d/zmin).toFixed(1),'(cap 75)');
console.log('sealed room wall point: centroid 1.28 m away, 0.68 m below ->',atn(1.28/0.68).toFixed(1),'deg from the merged aim (cone 60)');
