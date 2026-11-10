const lin=c=>{c/=255;return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4)};
const lum=h=>{const r=parseInt(h.slice(1,3),16),g=parseInt(h.slice(3,5),16),b=parseInt(h.slice(5,7),16);return [lin(r),lin(g),lin(b),0.2126*lin(r)+0.7152*lin(g)+0.0722*lin(b)]};
function k(K){const t=Math.max(2000,Math.min(6500,K))/100;let r,g,b;if(t<=66){r=255;g=99.4708025861*Math.log(t)-161.1195681661;b=t<=19?0:138.5177312231*Math.log(t-10)-305.0447927307}else{r=329.698727446*Math.pow(t-60,-0.1332047592);g=288.1221695283*Math.pow(t-60,-0.0755148492);b=255}
const c=v=>Math.round(Math.max(0,Math.min(255,v))).toString(16).padStart(2,'0');return '#'+c(r)+c(g)+c(b)}
for (const h of ['#fff2d6',k(2700),k(3000),k(4000),k(5500),k(6500)]) console.log(h,lum(h).map(x=>x.toFixed(3)).join(' '));
