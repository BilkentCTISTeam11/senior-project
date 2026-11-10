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
