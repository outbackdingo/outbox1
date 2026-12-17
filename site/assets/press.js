/*!
MIT License

Copyright (c) 2026 Ryan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
"use strict";(()=>{var B=Math.PI/180,bt=Math.sqrt(1.6);function z({scale:t,azimuth:o=45,elevation:a=30}){let e=o*B,n=a*B;return{sinA:Math.sin(e),cosA:Math.cos(e),sinE:Math.sin(n),cosE:Math.cos(n),k:t*bt}}function M([t,o,a],e){let{origin:n}=e,{sinA:r,cosA:s,sinE:i,cosE:c,k:h}=z(e);return[n[0]+(t*r-o*s)*h,n[1]+((t*s+o*r)*i-a*c)*h]}function Mt(t){let{sinA:o,cosA:a}=z(t);return[a,o]}var at=t=>{let o=(Math.round(t*10)/10).toFixed(1).replace(/\.0$/,"");return o==="-0"?"0":o};function g(t,o=!1){return t.length?t.map(([a,e],n)=>`${n?"L":"M"}${at(a)} ${at(e)}`).join("")+(o?"Z":""):""}function wt({x:t,y:o,w:a,d:e,r:n},r=8){let s=Math.max(0,Math.min(n,a/2,e/2)),i=[[t+a-s,o+s,-90],[t+a-s,o+e-s,0],[t+s,o+e-s,90],[t+s,o+s,180]],c=[];for(let[h,A,E]of i){let v=s>0?r:0;for(let m=0;m<=v;m++){let p=(E+(v?90*m/v:45))*B;c.push([h+s*Math.cos(p),A+s*Math.sin(p)])}}return c}function et(t){let o=0;for(let a=0;a<t.length;a++){let[e,n]=t[a],[r,s]=t[(a+1)%t.length];o+=e*s-r*n}return o/2}var H=t=>et(t)<0?[...t].reverse():t;function At(t){let o=[...t].sort((r,s)=>r[0]-s[0]||r[1]-s[1]);if(o.length<3)return o;let a=(r,s,i)=>(s[0]-r[0])*(i[1]-r[1])-(s[1]-r[1])*(i[0]-r[0]),e=[];for(let r of o){for(;e.length>=2&&a(e[e.length-2],e[e.length-1],r)<=0;)e.pop();e.push(r)}let n=[];for(let r=o.length-1;r>=0;r--){let s=o[r];for(;n.length>=2&&a(n[n.length-2],n[n.length-1],s)<=0;)n.pop();n.push(s)}return[...e.slice(0,-1),...n.slice(0,-1)]}function Z(t,o){let a=t.length,e=[],n=t.findIndex((s,i)=>s!==t[(i+a-1)%a]);if(n<0)return t[0]===o?[Array.from({length:a+1},(s,i)=>i%a)]:[];let r=null;for(let s=0;s<a;s++){let i=(n+s)%a;t[i]===o?(r||(r=[i]),r.push((i+1)%a)):r&&(e.push(r),r=null)}return r&&e.push(r),e}function nt(t,o,a,e,n={}){let r=n.convex??!0,s=t.length,i=et(t)>0,[c,h]=Mt(e),{sinA:A,cosA:E}=z(e),v=t.map(([l,d],u)=>{let[y,$]=t[(u+1)%s],S=y-l,O=$-d,b=Math.hypot(S,O)||1;return i?[O/b,-S/b]:[-O/b,S/b]}),m=v.map(([l,d])=>l*c+d*h>1e-9),p=t.map(([l,d])=>M([l,d,o+a],e)),x=t.map(([l,d])=>M([l,d,o],e)),k=[],K=[];for(let l of Z(m,!1))k.push(g(l.map(d=>p[d])));for(let l of Z(m,!0))K.push(g(l.map(d=>p[d]))),a>0&&k.push(g(l.map(d=>x[d])));if(a>0)for(let l=0;l<s;l++)m[(l+s-1)%s]!==m[l]&&k.push(g([p[l],x[l]]));let V;if(r)V=g(At([...p,...x]),!0);else{let l=[g(H(p),!0),g(H(x),!0)];for(let d=0;d<s;d++){if(!m[d])continue;let u=(d+1)%s;l.push(g(H([p[d],p[u],x[u],x[d]]),!0))}V=l.join("")}let N=Array.from({length:4},()=>[]);if(a>0){let[l,d]=[-A,E];for(let u=0;u<s;u++){if(!m[u])continue;let[y,$]=v[u],S=(y*l+$*d+1)/2,O=Math.min(3,Math.max(0,Math.floor(S*4))),b=(u+1)%s;N[O].push(g(H([p[u],p[b],x[b],x[u]]),!0))}}let Q;if(n.bevel&&n.bevel>0){let l=n.bevel,u=t.map(([y,$],S)=>{let[O,b]=v[(S+s-1)%s],[kt,$t]=v[S],X=O+kt,tt=b+$t,ot=Math.hypot(X,tt)||1;return[y-X/ot*l,$-tt/ot*l]}).map(([y,$])=>M([y,$,o+a],e));Q=Z(m,!0).map(y=>g([p[y[0]],...y.slice(1,-1).map($=>u[$]),p[y[y.length-1]]])).join("")}return{fill:V,outline:k.join(""),crease:K.join(""),top:g(H(p),!0),shades:N.map(l=>l.join("")),bevel:Q}}var St=(t,o=8)=>wt(t,o);function G(t,o,a,e,n=8,r=0){return nt(St(t,n),o,a,e,{convex:!0,bevel:r})}function jt(t,o,a,e=40){return Array.from({length:e},(n,r)=>{let s=r/e*Math.PI*2;return[t+a*Math.cos(s),o+a*Math.sin(s)]})}function st(t,o,a,e,n,r,s=32,i=0){return nt(jt(t,o,a,s),e,n,r,{convex:!0,bevel:i})}function It(t,o,a,e=!1){return g(t.map(([n,r])=>M([n,r,o],a)),e)}var rt=(t,o,a,e)=>It([t,o],a,e);function D({x:t,y:o,w:a,d:e},n=0){return[[t+n,o+n],[t+a-n,o+n],[t+n,o+e-n],[t+a-n,o+e-n]]}function R({x:t,y:o,w:a,d:e},n,r){let s=[];for(let i of[t,t+a])for(let c of[o,o+e])for(let h of[n,r])s.push([i,c,h]);return s}var it=(t,o,a,e)=>G(t,o,a,e).fill;function lt(t,[o,a,e]){let n=M([0,0,0],t),r=M([o,a,e],t);return[r[0]-n[0],r[1]-n[1]]}var P=t=>Math.round(t*1e3)/1e3;function ct(t,o,a){let e=M([t[0],t[1],o],a),n=r=>{let[s,i]=M(r,a);return[s-e[0],i-e[1]]};return{origin:e,x:n([t[0]+1,t[1],o]),y:n([t[0],t[1]+1,o]),z:n([t[0],t[1],o+1])}}var C=(t,o,a)=>`matrix(${P(t[0])} ${P(t[1])} ${P(o[0])} ${P(o[1])} ${P(a[0])} ${P(a[1])})`;function q(t,o,a,e="x"){let{origin:n,x:r,y:s}=ct(t,o,a);return e==="x"?C(r,s,n):C([-s[0],-s[1]],r,n)}function dt(t,o,a,e){let{origin:n,x:r,y:s,z:i}=ct(t,o,a),c=[-i[0],-i[1]];return C(e==="left"?r:[-s[0],-s[1]],c,n)}function ft(t,o,a,{pad:e=24,headroom:n=0,azimuth:r=45,elevation:s=30}={}){let i={origin:[0,0],scale:1,azimuth:r,elevation:s},c=t.map(k=>M(k,i)),h=c.map(([k])=>k),A=c.map(([,k])=>k),E=Math.min(...h),v=Math.max(...h),m=Math.min(...A),p=Math.max(...A),x=Math.min((o-e*2)/(v-E),(a-e*2-n)/(p-m));return{origin:[o/2-(E+v)/2*x,n+(a-n)/2-(m+p)/2*x],scale:x,azimuth:r,elevation:s}}var Ot=t=>t.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"),W=t=>Object.entries(t).filter(([,o])=>o!==void 0&&o!==!1).map(([o,a])=>` ${o}="${Ot(String(a))}"`).join("");function pt(t,{tone:o="hi",crease:a="faint",halo:e=!1,lit:n=!1,flat:r=!1,className:s,inner:i=""}={}){let c=[];return e&&c.push(`<path class="iso-halo" d="${t.fill}"/>`),c.push(`<path class="iso-fill" d="${t.fill}"/>`),r||(t.shades.forEach((h,A)=>{h&&c.push(`<path class="iso-shade" data-shade="${A}" d="${h}"/>`)}),c.push(`<path class="iso-top" d="${t.top}"/>`)),a!=="none"&&t.crease&&c.push(`<path class="iso-line iso-crease" data-tone="${a}" d="${t.crease}"/>`),a!=="none"&&t.bevel&&c.push(`<path class="iso-line iso-bevel" data-tone="${a}" d="${t.bevel}"/>`),i&&c.push(i),c.push(`<path class="iso-line iso-edge" data-tone="${o}" d="${t.outline}"/>`),`<g${W({class:s?`iso-solid ${s}`:"iso-solid","data-lit":n?"":void 0,"data-seamless":t.seamless?"":void 0})}>${c.join("")}</g>`}function ht(t,{tone:o="lo",dotted:a=!1,dashed:e=!1,flow:n=!1,className:r,free:s}={}){return t?`<path${W({class:r?`iso-line ${r}`:"iso-line","data-tone":o,"data-free":s===!0?"":s||void 0,"data-dotted":a?"":void 0,"data-dashed":e?"":void 0,"data-flow":n?"":void 0,d:t})}/>`:""}function mt({width:t,height:o,label:a,body:e,standalone:n=!1,className:r}){let s=n?`<style>${Et}</style>`:"";return`<svg${W({xmlns:"http://www.w3.org/2000/svg",class:`iso-svg${n?" iso":""}${r?` ${r}`:""}`,"data-theme":n||void 0,viewBox:`0 0 ${t} ${o}`,role:"img","aria-label":a})}>${s}${Array.isArray(e)?e.join(""):e}</svg>`}var Et=`
.iso{
  --anatomy-page:#0b0b0b;--anatomy-card:#131313;--anatomy-text:#a3a3a3;--anatomy-strong:#e6e6e6;--anatomy-muted:#6e6e6e;
  --anatomy-paper:#131313;--anatomy-face:#1b1b1b;--anatomy-top:#1c1c1c;
  --anatomy-shade-0:#0f0f0f;--anatomy-shade-1:#121212;--anatomy-shade-2:#151515;--anatomy-shade-3:#181818;
  --anatomy-lit-top:#262626;--anatomy-lit-shade:#1d1d1d;
  --anatomy-hi:#d4d4d4;--anatomy-mid:#6a6a6a;--anatomy-lo:#3e3e3e;--anatomy-faint:#2a2a2a;--anatomy-lit:#ffffff;
  --anatomy-halo:#050505;--anatomy-halo-opacity:.9;--anatomy-dot:#e6e6e6;
  --anatomy-red:#ff6b6b;--anatomy-green:#6be0a0;--anatomy-blue:#6b9bff;
  --anatomy-weight:.6px;--anatomy-ease:cubic-bezier(.32,.72,0,1);
  --anatomy-mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
  --anatomy-lift:inset 0 1px 0 0 #ffffff0a,inset 0 0 0 1px #ffffff06,0 0 0 1px #00000026,0 1px 1px -.5px #00000014,0 3px 3px -1.5px #00000014,0 6px 6px -3px #00000014,0 12px 12px -6px #00000014;
}
.iso[data-theme="light"]{
  --anatomy-page:#f2f2ef;--anatomy-card:#fbfbfa;--anatomy-text:#57575a;--anatomy-strong:#18181a;--anatomy-muted:#8c8c90;
  --anatomy-paper:#fbfbfa;--anatomy-face:#ffffff;--anatomy-top:#ffffff;
  --anatomy-shade-0:#dcdcd9;--anatomy-shade-1:#e5e5e2;--anatomy-shade-2:#ededea;--anatomy-shade-3:#f4f4f1;
  --anatomy-lit-top:#ffffff;--anatomy-lit-shade:#eeeeeb;
  --anatomy-hi:#26262a;--anatomy-mid:#8a8a8f;--anatomy-lo:#b4b4b8;--anatomy-faint:#d4d4d6;--anatomy-lit:#000000;
  --anatomy-halo:#8a8a80;--anatomy-halo-opacity:.32;--anatomy-dot:#3a3a3e;
  --anatomy-red:#e5484d;--anatomy-green:#30a46c;--anatomy-blue:#3e63dd;
  --anatomy-lift:inset 0 1px 0 0 #ffffff,0 0 0 1px #0000000f,0 1px 1px -.5px #0000000a,0 3px 3px -1.5px #0000000a,0 6px 6px -3px #0000000a,0 12px 12px -6px #0000000a;
}
.iso-svg{display:block;width:100%;height:auto;overflow:visible}
.iso-svg path,.iso-svg circle{vector-effect:non-scaling-stroke}
.iso-fill{fill:var(--anatomy-paper);stroke:none}
.iso-solid[data-lit]>.iso-fill{fill:var(--anatomy-face)}
.iso-shade,.iso-top{stroke:none}
.iso-shade[data-shade="0"]{fill:var(--anatomy-shade-0)}
.iso-shade[data-shade="1"]{fill:var(--anatomy-shade-1)}
.iso-shade[data-shade="2"]{fill:var(--anatomy-shade-2)}
.iso-shade[data-shade="3"]{fill:var(--anatomy-shade-3)}
.iso-top{fill:var(--anatomy-top)}
.iso-solid[data-lit]>.iso-top{fill:var(--anatomy-lit-top)}
.iso-solid[data-lit]>.iso-shade{fill:var(--anatomy-lit-shade)}
.iso-solid[data-seamless]>.iso-shade,.iso-solid[data-seamless]>.iso-top{stroke-width:.4;stroke-linejoin:round}
.iso-solid[data-seamless]>.iso-shade[data-shade="0"]{stroke:var(--anatomy-shade-0)}
.iso-solid[data-seamless]>.iso-shade[data-shade="1"]{stroke:var(--anatomy-shade-1)}
.iso-solid[data-seamless]>.iso-shade[data-shade="2"]{stroke:var(--anatomy-shade-2)}
.iso-solid[data-seamless]>.iso-shade[data-shade="3"]{stroke:var(--anatomy-shade-3)}
.iso-solid[data-seamless]>.iso-top{stroke:var(--anatomy-top)}
.iso-solid[data-seamless][data-lit]>.iso-top{stroke:var(--anatomy-lit-top)}
.iso-solid[data-seamless][data-lit]>.iso-shade{stroke:var(--anatomy-lit-shade)}
.iso-solid[data-lit]>.iso-edge{stroke:var(--anatomy-lit)}
.iso-halo{fill:var(--anatomy-halo);stroke:none;filter:blur(9px);opacity:var(--anatomy-halo-opacity);transform:translateY(3px)}
.iso-line{fill:none;stroke:var(--anatomy-lo);stroke-width:var(--anatomy-weight);stroke-linecap:round;stroke-linejoin:round}
.iso-line[data-tone="hi"]{stroke:var(--anatomy-hi)}
.iso-line[data-tone="mid"]{stroke:var(--anatomy-mid)}
.iso-line[data-tone="lo"]{stroke:var(--anatomy-lo)}
.iso-line[data-tone="faint"]{stroke:var(--anatomy-faint)}
.iso-line[data-tone="lit"]{stroke:var(--anatomy-lit)}
.iso-line[data-tone="red"]{stroke:var(--anatomy-red)}
.iso-line[data-tone="green"]{stroke:var(--anatomy-green)}
.iso-line[data-tone="blue"]{stroke:var(--anatomy-blue)}
.iso-line[data-dotted]{stroke-dasharray:.01 3.5;stroke-width:1}
.iso-line[data-dashed]{stroke-dasharray:3 3}
.iso-line[data-flow]{stroke-dasharray:2 6}
.iso-wire-end{fill:var(--anatomy-paper);stroke:var(--anatomy-lo);stroke-width:var(--anatomy-weight)}
.iso-wire[data-tone="hi"] .iso-wire-end{stroke:var(--anatomy-hi)}
.iso-wire[data-tone="mid"] .iso-wire-end{stroke:var(--anatomy-mid)}
.iso-wire[data-tone="faint"] .iso-wire-end{stroke:var(--anatomy-faint)}
.iso-wire[data-tone="lit"] .iso-wire-end{stroke:var(--anatomy-lit)}
.iso-dots circle{fill:var(--anatomy-dot);stroke:none;opacity:.32}
.iso-dots[data-tone="hi"] circle{opacity:.85}
.iso-dots[data-tone="mid"] circle{opacity:.45}
.iso-dots[data-tone="lo"] circle{opacity:.22}
.iso-dots[data-tone="faint"] circle{opacity:.12}
.iso-face-text{fill:var(--anatomy-mid);font-family:var(--anatomy-mono);letter-spacing:.04em}
.iso-face-text[data-tone="hi"]{fill:var(--anatomy-hi)}
.iso-face-text[data-tone="lo"]{fill:var(--anatomy-lo)}
.iso-face-text[data-tone="faint"]{fill:var(--anatomy-faint)}
.tb-body{fill:var(--anatomy-shade-2);stroke:none}
.tb-shine{fill:var(--anatomy-top);stroke:none}
.tb-shade{fill:var(--anatomy-shade-0);stroke:none}
.tb-ring{fill:none;stroke:var(--anatomy-lo);stroke-width:.45;stroke-linecap:butt;stroke-linejoin:round}
.tb-ring[data-tone="mid"]{stroke:var(--anatomy-mid)}
.tb-ring[data-tone="faint"]{stroke:var(--anatomy-faint)}
.tb-ring[data-tone="hi"]{stroke:var(--anatomy-hi)}
@keyframes iso-flow{to{stroke-dashoffset:-32}}
@keyframes iso-pulse{0%,100%{opacity:.18}12%{opacity:1}40%{opacity:.18}}
.iso-line[data-flow]{animation:iso-flow 1600ms linear infinite}
.iso-dots circle[data-pulse]{animation:iso-pulse 1600ms steps(1,end) infinite;animation-delay:var(--pulse-at,0ms)}
.iso-figure{margin:32px 0 36px}
.iso-plate{position:relative;padding:52px 24px;border-radius:0;background:var(--anatomy-card);box-shadow:0 0 0 1px var(--anatomy-mid);--anatomy-paper:var(--anatomy-card)}
.iso-plate-corners{position:absolute;inset:18px 20px;pointer-events:none}
.iso-plate-corner{position:absolute;color:var(--anatomy-muted);font-family:var(--anatomy-mono);font-size:10.5px;line-height:1;letter-spacing:.04em;white-space:nowrap}
.iso-plate-corner[data-corner="fig"]{top:0;left:0;color:var(--anatomy-text)}
.iso-plate-corner[data-corner="title"]{top:0;right:0;text-transform:uppercase;letter-spacing:.1em}
.iso-plate-corner[data-corner="hint"]{bottom:0;left:0;text-transform:uppercase;letter-spacing:.1em}
.iso-plate-corner[data-corner="readout"]{right:0;bottom:0;color:var(--anatomy-text);font-variant-numeric:tabular-nums}
.iso-plate .iso-svg{margin:0 auto}
.iso-legend{display:grid;gap:8px;margin-top:12px;color:var(--anatomy-muted);font-size:13px;line-height:1.55}
.iso-keys{display:flex;flex-wrap:wrap;gap:6px 18px}
.iso-key{display:inline-flex;align-items:center;gap:7px}
.iso-swatch{width:16px;height:10px;flex:none;overflow:visible}
.iso-swatch path{fill:none;stroke:var(--anatomy-hi);stroke-width:1;vector-effect:non-scaling-stroke;stroke-linejoin:round;stroke-linecap:round}
.iso-swatch[data-mark="raised"] path,.iso-swatch[data-mark="flat"] path{stroke:var(--anatomy-mid)}
.iso-swatch[data-mark="lit"] path{stroke:var(--anatomy-lit)}
.iso-swatch[data-mark="dim"] path{stroke:var(--anatomy-lo)}
.iso-swatch[data-mark="dotted"] path{stroke-dasharray:.01 3;stroke-width:1.4}
.iso-swatch[data-mark="dashed"] path{stroke-dasharray:3 2.5}
.iso-swatch[data-mark="red"] path{stroke:var(--anatomy-red)}
.iso-swatch[data-mark="green"] path{stroke:var(--anatomy-green)}
.iso-swatch[data-mark="blue"] path{stroke:var(--anatomy-blue)}
.iso-swatch-crease{stroke:var(--anatomy-lo)!important}
@media (max-width:560px){.iso-plate{padding:48px 12px 70px}.iso-plate-corner[data-corner="hint"]{bottom:18px}}
@media (prefers-reduced-motion:reduce){.iso-line[data-flow],.iso-dots circle[data-pulse]{animation:none}}
`;var T={x:-153,y:-46,w:306,d:92,r:6},L={x:-26,y:-44,w:52,d:88,r:5},ut=540,xt=294,I=ft([...R(T,0,21),...R(L,21,109)],ut,xt,{pad:10,azimuth:61,elevation:27}),yt=(t,o)=>pt(t,{className:o}),_=(t,o,a,e,n=.6)=>yt(G(t,o,a,I,5,n),e),w=(t,o,a,e,n,r,s,i=1)=>_({x:t,y:o,w:a,d:e,r:i},n,r,s),j=(t,o,a,e,n,r)=>yt(st(t,o,a,e,n,I,24,.35),r),Tt=t=>ht(t),Y=(t,o,a)=>j(t,o,2.3,a,1,"steel")+Tt(rt([t-2,o],[t+2,o],a+1,I)),U=(t,o,a,e)=>`<g transform="${dt([t,o],a,I,"left")}">${e}</g>`,gt=[],f=(...t)=>gt.push(...t);f(`<path fill="#32250915" d="${it(T,0,1,I)}"/>`);for(let[t,o]of D(T,14))f(j(t,o,7,0,5,"graphite"));f(_(T,5,4,"graphite"),_(T,9,11,"cream",1.5));for(let[t,o]of D(T,6))f(Y(t,o,20));for(let t of[-134,88])for(let o=0;o<12;o++)f(U(t+o*3.6,46,17,'<rect width="1.5" height="6" rx=".75" fill="#403d38"/>'));f(U(-74,46,18,'<text font-family="monospace" font-size="8" font-weight="700" y="6">OP \u2014 01</text>'));f(w(-149,-30,298,60,20,2,"graphite",3));for(let t=-147;t<147;t+=7)f(w(t,-28,6.4,56,22,1.5,"belt",.5));for(let t of[-38,38]){f(w(-138,t-4,276,8,20,4,"steel",2));for(let o of[-132,-40,40,132])f(Y(o,t,24))}function vt(t){f(w(-23,t-6,46,12,24,6,"graphite",2),w(-19,t-5,38,10,30,46,"cream",1.5));for(let o of[-13,13])f(w(o-1,t-1,2,6,30,46,"steel"));f(w(-22,t-6,44,12,76,4,"graphite",2))}vt(-38);f('<g class="letter">',w(-40,-24,80,48,23.5,1.5,"paper",1.5),`<g transform="${q([0,0],25,I)}">
    <path stroke="#423e38" stroke-width="2" d="M-33 -16h18M-33 -11h12M-18 5H8M-18 10H2M-18 15H5"/>
    <rect x="20" y="-18" width="14" height="16" fill="#ff601f"/>
    <g class="postmark" fill="none" stroke="#b33e0b" stroke-width="1.5">
      <circle r="13"/><circle r="10"/><path stroke-width="3" d="M-6 0l4 4 8-9"/>
    </g>
  </g></g>`);f('<g class="ram">',j(0,0,15,45,4,"graphite"),j(0,0,18,49,5,"steel"),w(-22,-25,44,50,54,12,"orange",4),j(0,0,10,66,33,"steel"),"</g>");vt(38);f(U(-14,43,69,'<rect width="28" height="23" rx="2" fill="#272623"/><path d="M5 11h17m-6-6 6 6-6 6" fill="none" stroke="#fff9ee" stroke-width="2"/>'));f(_(L,80,4,"steel"),_(L,84,16,"orange",2));for(let[t,o]of D(L,7))f(Y(t,o,100));f(j(0,0,17,100,3,"graphite"),j(0,0,14,103,4,"steel"),j(0,0,11,107,2,"graphite"));f(`<g transform="${q([0,0],109,I)}"><path d="M-6 -2L0 3 6-2M-2-4v2M2-4v2" stroke-linecap="round" stroke-linejoin="round" stroke="#fffaf2" stroke-width="2" fill="none"/></g>`);f(U(-16,44,96,'<rect width="32" height="9" rx="3" fill="#292722"/><circle fill="#ff7834" cx="6" cy="4.5" r="2.5"/><circle class="sent" cx="16" cy="4.5" r="2.5"/><circle class="arrived" cx="26" cy="4.5" r="2.5"/>'));var F=document.getElementById("press"),J=t=>lt(I,t).map(o=>o+"px").join(",");F.style.setProperty("--input",J([-99,0,0]));F.style.setProperty("--output",J([99,0,0]));F.style.setProperty("--contact",J([0,0,-20]));F.innerHTML=mt({width:ut,height:xt,body:gt,label:"Orangepost mail press"});})();
