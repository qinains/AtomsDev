import { memo } from 'react'

export function Mark() {
  return <svg className="atom-mark" viewBox="0 0 42 42" aria-hidden="true">
    {[0, 60, 120].map(r => <ellipse key={r} cx="21" cy="21" rx="18.8" ry="7.5" transform={`rotate(${r},21,21)`} strokeWidth="3" stroke="currentColor" fill="none" />)}
    <circle cx="21" cy="21" r="3" fill="currentColor" />
  </svg>
}

// Draw the back halves first so the two acrylic rings intertwine.
function arc(radius:number, near:boolean, reverse=false) {
  const y = +(radius * .408).toFixed(2)
  return `A ${radius} ${y} 0 0 ${Number(near === reverse)} ${reverse ? -radius : radius} 0`
}

function Ring({angle, front, scale=1}: {angle:number;front:boolean;scale?:number}) {
  const path = (r:number) => `M${-r} 0 ${arc(r,front)}`
  const side = (r:number) => `${path(r)} v16 a${r} ${r*.408} 0 0 ${Number(front)} ${-r*2} 0 Z`
  const face = `${path(151)} L116 0 ${arc(116,front,true)} Z`
  return <g transform={`translate(212 114) rotate(${angle}) scale(${scale})`} opacity={front ? 1 : .9}>
    <path d={side(front ? 116 : 151)} fill="url(#side)" />
    <path d={face} transform="translate(0 16)" fill="url(#bottom)" />
    <path d={side(front ? 151 : 116)} fill="url(#side)" />
    <path d={face} fill="url(#surface)" />
    <path d={face} fill="url(#light)" />
    {[116,119,145,148,151].map((r,i) =>
      <path key={r} d={path(r)} fill="none" stroke="white" opacity={[.84,.38,.3,.57,.97][i]} strokeWidth={i===2?2:1.1} />)}
    {[2,10,14,16].map((offset,i) =>
      <path key={offset} d={path(front?151:116)} transform={`translate(0 ${offset})`} fill="none" opacity={.45} strokeWidth=".95" stroke={i===3?'#e04808':'#fff'} />)}
  </g>
}

const gradients = {
  side:['#ce3704','#ff8632','#ffbd62','#fa4904','#ff7614','#ffb754','#ff4e05','#ff7b32','#ffdc90','#ffb238','#fa4304','#fc4b0d','#ff8a2e','#fff1ad','#e84b08'],
  surface:['#ff6a09','#ffe2a0','#fff0d6','#ff8241','#ff5006','#ff9249','#ffa954','#ff6b0c','#ff9045','#ffd87a','#ffc88e','#ff6917','#ffab65','#ffffe8','#ff8d35'],
  bottom:['#ff7120','#fa5400','#ffde98','#f94704','#ff8223','#ff9540','#ff4612','#ff6529','#ffd689','#ff9500','#ef2e00']
}

export const Sculpture = memo(function Sculpture() {
  return <svg className="sculpture" viewBox="0 0 420 252" aria-hidden="true">
    <defs>
      {Object.entries(gradients).map(([id,colors]) => <linearGradient key={id} id={id} gradientUnits="userSpaceOnUse" x1="-151" x2="151">
        {colors.map((c,i) => <stop key={i} offset={i/(colors.length-1)} stopColor={c} stopOpacity={id==='side'?.93:.8} />)}
      </linearGradient>)}
      <linearGradient id="light" x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="#fff" stopOpacity=".35"/><stop offset=".18" stopColor="#fff" stopOpacity="0"/>
        <stop offset=".74" stopColor="#ff7400" stopOpacity=".36"/><stop offset="1" stopColor="white" stopOpacity=".45"/>
      </linearGradient>
      <radialGradient id="bead" cx=".49" cy=".52" r=".55" fx=".21" fy=".15">
        <stop stopColor="white"/><stop offset=".15" stopColor="#fff4e1"/><stop offset=".25" stopColor="#ffbd6a"/>
        <stop offset=".5" stopColor="#ff7f23"/><stop offset=".79" stopColor="#ff530b"/><stop offset=".9" stopColor="#ef3e00"/>
        <stop offset=".97" stopColor="#ffae41"/><stop offset="1" stopColor="#ffe59a"/>
      </radialGradient>
      <radialGradient id="halo">
        <stop stopColor="#f90" stopOpacity=".25"/><stop offset="1" stopColor="#ff7c00" stopOpacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="225" cy="229" rx="145" ry="19" fill="url(#halo)"/>
    <ellipse cx="208" cy="122" rx="198" ry="50" transform="rotate(-13 208 122)" stroke="#ff9e59" opacity=".52" strokeWidth=".8" fill="none" strokeDasharray="2 3"/>
    <Ring angle={31} front={false} scale={.91}/>
    <Ring angle={-31} front={false}/>
    <circle cx="212" cy="121" r="38" fill="url(#bead)"/>
    <Ring angle={31} front scale={.91}/>
    <Ring angle={-31} front />
    <circle cx="53" cy="124" r="11" fill="url(#bead)"/>
    <circle cx="372" cy="111" r="8" fill="url(#bead)"/>
    <circle cx="344" cy="24" r="4" fill="url(#bead)"/>
  </svg>
})

export function DashboardArt() {
  return <svg viewBox="0 0 336 168" className="studio-art" aria-hidden="true">
    <rect width="336" height="168" fill="#dbe5d9" />
    <rect x="28" y="21" width="280" height="167" fill="#fbfcf8" rx="9"/>
    <circle cx="44" cy="35" r="4" fill="#304e42"/>
    <text x="52" y="38" fill="#1f312e" fontSize="8.5" fontWeight="800">Folio</text>
    <path d="M37 49h262" stroke="#e5e9e1"/>
    {['Overview','Wallets','Reports'].map((s,i)=><text key={s} x={105+i*38} y="37" fill="#40514c" fontSize="5.6" fontWeight={i ? 500 : 800}>{s}</text>)}
    <circle cx="292" cy="35" r="5.3" fill="#c69c6a"/>
    <text x="42" y="67" fontSize="10" fontWeight="800" fill="#10261c">Financial overview</text>
    <g transform="translate(41 77)">
      <rect width="159" height="91" fill="#193b32" rx="7"/>
      <text x="11" y="15" fontSize="6" fill="#ebeedb">Total balance</text>
      <text x="11" y="33" fontSize="15" fontWeight="700" fill="#f3f5e6">$36,241.50</text>
      <defs><linearGradient id="growth" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#c9f567" stopOpacity=".5"/><stop offset="1" stopColor="#effe92" stopOpacity="0"/></linearGradient></defs>
      <path d="M8 74C18 70 27 52 38 59S54 66 66 58S87 43 96 48S105 59 119 51L149 31V90H8Z" fill="url(#growth)"/>
      <path d="M8 74C18 70 27 52 38 59S54 66 66 58S87 43 96 48S105 59 119 51L149 31" fill="none" stroke="#e4ffa6" strokeWidth="1.6"/>
      <circle cx="149" cy="31" r="2" fill="#e4ffa6"/>
    </g>
    <g transform="translate(208 77)">
      <rect width="87" height="91" fill="#edf1e9" rx="7"/>
      <text x="9" y="15" fontSize="6" fill="#274136">Spending activity</text>
      <text x="9" y="30" fontSize="10" fontWeight="700" fill="#17382e">$2,850.00</text>
      {[22,40,28,30,44,32,14].map((h,i)=><rect key={i} x={9+i*10} y={81-h} width="6.8" height={h} fill={i===4?'#26483d':'#bacaad'} rx="3"/>)}
    </g>
  </svg>
}

export function FocusArt() {
  return <svg viewBox="0 0 336 168" className="studio-art" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x1="1" y1="0" x2=".28" y2="1">
        <stop stopColor="#8994fb"/><stop offset=".38" stopColor="#b6adfa"/><stop offset=".74" stopColor="#e9c2ed"/><stop offset="1" stopColor="#f8d3c7"/>
      </linearGradient>
      <linearGradient id="hill" x1=".7" x2=".3" y1="0" y2="1">
        <stop stopColor="#f6dbfb"/><stop offset=".48" stopColor="#c1a6f2"/><stop offset="1" stopColor="#978be8"/>
      </linearGradient>
      <linearGradient id="wave" x1=".7" x2=".3" y1="0" y2="1">
        <stop stopColor="#f4daff"/><stop offset="1" stopColor="#9188e9"/>
      </linearGradient>
    </defs>
    <rect width="336" height="168" fill="url(#sky)"/>
    <path d="M0 81 Q62 79 112 112T235 139T336 84V168H0Z" fill="url(#hill)"/>
    <path d="M0 150 C51 88 166 171 223 122S289 67 336 68V168H0Z" fill="url(#wave)"/>
    <path d="M0 115 Q57 110 112 143T235 153T336 119V168H0Z" fill="url(#hill)"/>
    <circle cx="168" cy="83" r="66" fill="white" fillOpacity=".06" stroke="white" strokeOpacity=".6"/>
    <circle cx="168" cy="83" r="62" fill="white" fillOpacity=".13" stroke="white" strokeOpacity=".55" strokeDasharray=".5 6" strokeWidth="4"/>
    <circle cx="168" cy="83" r="66" stroke="white" strokeWidth="2.4" strokeDasharray="89 400" strokeLinecap="round" fill="none" transform="rotate(-90 168 83)"/>
    <text x="168" y="54" textAnchor="middle" fill="#fff" fontSize="7.5" letterSpacing="2" fontWeight="700">FOCUS</text>
    <text x="168" y="92" textAnchor="middle" fill="white" letterSpacing="-2" fontSize="36" fontWeight="600">25:00</text>
    <circle cx="168" cy="117" r="10" fill="white"/>
    <path d="M166 113l6 4-6 4z" fill="#a295e4"/>
  </svg>
}

export function TravelArt() {
  return <svg viewBox="0 0 336 168" className="studio-art" aria-hidden="true">
    <defs>
      <linearGradient id="sunset" x1=".4" x2=".6" y1=".1" y2=".84"><stop stopColor="#ffb772"/><stop offset="1" stopColor="#ffe2a2"/></linearGradient>
      <linearGradient id="mount" x1=".4" x2=".6" y1=".1" y2=".9"><stop stopColor="#b0421c"/><stop offset="1" stopColor="#691d17"/></linearGradient>
    </defs>
    <rect width="336" height="168" fill="url(#sunset)"/>
    <circle cx="253" cy="94" r="38" fill="#fff6d0"/>
    <text x="18" y="21" fontSize="6.4" fill="#562b1f" fontWeight="800" letterSpacing="1.5">FIELD NOTES</text>
    <path d="M306 16h12 M306 20h12" stroke="#562b1f"/>
    <text x="17" y="75" fontSize="46" fontFamily="Georgia,serif" fontStyle="italic" letterSpacing="-2.5" fill="#421f1a">Wander.</text>
    <path d="M0 80L12 77L23 80L36 88L58 89L73 97L110 98L162 112L192 106L212 103L250 84L263 81L276 74L293 78L314 67L327 69L336 62V168H0Z" fill="#f09052"/>
    <path d="M0 105L41 95L62 99L79 105L109 106L137 119L172 120L194 109L205 112L230 102L248 99L259 93L276 87L296 91L310 91L336 82V168H0Z" fill="#d55a31"/>
    <path d="M0 90L19 99L36 102L53 114L80 116L116 128L145 135L174 133L209 115L225 117L250 109L275 111L288 103L305 101L336 88V168H0Z" fill="url(#mount)"/>
    <path d="M0 107L35 115L56 132L75 133L98 142L115 142L139 150L166 145L189 144L214 133L240 125L253 126L289 106L336 98V168H0Z" fill="#5c2418"/>
    <path d="M0 123L33 128L71 146L113 155L149 161L183 151L209 147L223 145L240 136L252 139L282 126L307 123L336 104V168H0Z" fill="#301917"/>
  </svg>
}
