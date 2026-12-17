import * as k from 'iso-kit'

// Orthographic projection shared by every machined part and both moving axes.
const deck = { x:-153, y:-46, w:306, d:92, r:6 }
const bridge = { x:-26, y:-44, w:52, d:88, r:5 }
const width = 540, height = 294
const P = k.fitProjection([...k.boxCorners(deck,0,21), ...k.boxCorners(bridge,21,109)],
  width,height,{ pad:10, azimuth:61, elevation:27 })
const solid = (paths, className) => k.solidSvg(paths,{className})
const slab = (plan,z,h,color,bevel=.6) => solid(k.slabOf(plan,z,h,P,5,bevel),color)
const box = (x,y,w,d,z,h,color,r=1) => slab({x,y,w,d,r},z,h,color)
const disc = (x,y,r,z,h,color) => solid(k.cylinder(x,y,r,z,h,P,24,.35),color)
const line = d => k.lineSvg(d)
const bolt = (x,y,z) => disc(x,y,2.3,z,1,'steel') + line(k.lineOnTop([x-2,y],[x+2,y],z+1,P))
const face = (x,y,z,body) => `<g transform="${k.sideMatrix([x,y],z,P,'left')}">${body}</g>`
const parts = []
const add = (...items) => parts.push(...items)

add(`<path fill="#32250915" d="${k.haloOf(deck,0,1,P)}"/>`)
for (const [x,y] of k.corners(deck,14)) add(disc(x,y,7,0,5,'graphite'))
add(slab(deck,5,4,'graphite'),slab(deck,9,11,'cream',1.5))
for (const [x,y] of k.corners(deck,6)) add(bolt(x,y,20))
for (const x of [-134,88]) {
  for (let i=0;i<12;i++) add(face(x+i*3.6,46,17,'<rect width="1.5" height="6" rx=".75" fill="#403d38"/>'))
}
add(face(-74,46,18,'<text font-family="monospace" font-size="8" font-weight="700" y="6">OP — 01</text>'))
add(box(-149,-30,298,60,20,2,'graphite',3))
for (let x=-147; x<147; x+=7) add(box(x,-28,6.4,56,22,1.5,'belt',.5))
for (const y of [-38,38]) {
  add(box(-138,y-4,276,8,20,4,'steel',2))
  for (const x of [-132,-40,40,132]) add(bolt(x,y,24))
}
function column(y) {
  add(box(-23,y-6,46,12,24,6,'graphite',2),box(-19,y-5,38,10,30,46,'cream',1.5))
  for(const x of [-13,13]) add(box(x-1,y-1,2,6,30,46,'steel'))
  add(box(-22,y-6,44,12,76,4,'graphite',2))
}
column(-38)

// The card is drawn at the platen. Its input and output positions are
// translations along the table, so a mark made at contact travels with it.
add('<g class="letter">',box(-40,-24,80,48,23.5,1.5,'paper',1.5),
  `<g transform="${k.topMatrix([0,0],25,P)}">
    <path stroke="#423e38" stroke-width="2" d="M-33 -16h18M-33 -11h12M-18 5H8M-18 10H2M-18 15H5"/>
    <rect x="20" y="-18" width="14" height="16" fill="#ff601f"/>
    <g class="postmark" fill="none" stroke="#b33e0b" stroke-width="1.5">
      <circle r="13"/><circle r="10"/><path stroke-width="3" d="M-6 0l4 4 8-9"/>
    </g>
  </g></g>`)
add('<g class="ram">',disc(0,0,15,45,4,'graphite'),disc(0,0,18,49,5,'steel'),
  box(-22,-25,44,50,54,12,'orange',4),disc(0,0,10,66,33,'steel'),'</g>')
column(38)
add(face(-14,43,69,'<rect width="28" height="23" rx="2" fill="#272623"/><path d="M5 11h17m-6-6 6 6-6 6" fill="none" stroke="#fff9ee" stroke-width="2"/>'))
add(slab(bridge,80,4,'steel'),slab(bridge,84,16,'orange',2))
for (const [x,y] of k.corners(bridge,7)) add(bolt(x,y,100))
add(disc(0,0,17,100,3,'graphite'),disc(0,0,14,103,4,'steel'),disc(0,0,11,107,2,'graphite'))
add(`<g transform="${k.topMatrix([0,0],109,P)}"><path d="M-6 -2L0 3 6-2M-2-4v2M2-4v2" stroke-linecap="round" stroke-linejoin="round" stroke="#fffaf2" stroke-width="2" fill="none"/></g>`)
add(face(-16,44,96,'<rect width="32" height="9" rx="3" fill="#292722"/><circle fill="#ff7834" cx="6" cy="4.5" r="2.5"/><circle class="sent" cx="16" cy="4.5" r="2.5"/><circle class="arrived" cx="26" cy="4.5" r="2.5"/>'))

const press = document.getElementById('press')
const offset = vector => k.axisVector(P,vector).map(n=>n+'px').join(',')
press.style.setProperty('--input',offset([-99,0,0]))
press.style.setProperty('--output',offset([99,0,0]))
press.style.setProperty('--contact',offset([0,0,-20]))
press.innerHTML = k.figureSvg({width,height,body:parts,label:'Orangepost mail press'})
