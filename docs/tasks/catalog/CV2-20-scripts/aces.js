// three r186 ACESFilmicToneMapping (from tonemapping_pars_fragment), exposure 1
const mul=(m,v)=>[0,1,2].map(i=>m[i][0]*v[0]+m[i][1]*v[1]+m[i][2]*v[2]);
// GLSL mat3 column-major; rows below are transposed-correct as three defines ACESInputMat/OutputMat
const In=[[0.59719,0.35458,0.04823],[0.07600,0.90834,0.01566],[0.02840,0.13383,0.83777]];
const Out=[[1.60475,-0.53108,-0.07367],[-0.10208,1.10813,-0.00605],[-0.00327,-0.07276,1.07602]];
const fit=v=>v.map(x=>{const a=x*(x+0.0245786)-0.000090537;const b=x*(0.983729*x+0.4329510)+0.238081;return a/b});
function aces(c){c=c.map(x=>x/0.6);let v=mul(In,c);v=fit(v);v=mul(Out,v);return v.map(x=>Math.min(1,Math.max(0,x)))}
const enc=x=>255*(x<=0.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-0.055);
const px=L=>Math.round(enc(aces([L,L,L])[0]));
const albedo=0.6, atten=(d,c)=>Math.pow(Math.max(0,1-Math.pow(d/c,4)),2);
const amb=0.15*albedo/Math.PI;
console.log('ambient only day',px(amb),'night',px(0.07*albedo/Math.PI));
const d=2.58, E=5.4/(d*d)*atten(d,6);
console.log('E',E, 'direct+amb',px(E*albedo/Math.PI+amb), 'direct only', px(E*albedo/Math.PI));
for (const [I,label] of [[14.6,'36'],[16.2,'24'],[8.8,'60']]) { const E2=I/(d*d)*atten(d,6); console.log(label,E2,px(E2*albedo/Math.PI+amb), px(E2*albedo/Math.PI+0.07*albedo/Math.PI));}
console.log('E=5 overlap',px(5*albedo/Math.PI+amb));
for (const a of [0.07,0.10,0.15,0.25,0.33]) console.log('ambient',a,'px(alb .6)',px(a*0.6/Math.PI),'px(alb .8)',px(a*0.8/Math.PI));
// albedo sensitivity of the headline numbers
for (const alb of [0.3,0.45,0.6,0.8]) { const f=(I)=>px(I/(2.58*2.58)*atten(2.58,6)*alb/Math.PI+0.15*alb/Math.PI); console.log('albedo',alb,'100deg',f(5.4),'36deg',f(14.6)); }
