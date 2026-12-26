// The tape is driven by the existing player or by the capture clock. No audio is fetched here.
(() => {
  'use strict';
  const deck = document.querySelector('.recorder');
  if (!deck) return;
  const hint = deck.nextElementSibling.querySelector('span');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const repeat = (n, f) => Array.from({length:n}, (_,i) => f(i)).join('');
  const gradient = (id, colors, direction='x2="1" y2="1"') =>
    `<linearGradient id="${id}" ${direction}>${colors.map((c,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const hole = 'M-29-94 Q0-105 29-94 C47-88 51-76 42-61 L30-45 Q22-34 12-37 Q0-41-12-37 Q-22-34-30-45 L-42-61 C-51-76-47-88-29-94Z';
  const windows = repeat(3,i=>`<path d="${hole}" transform="rotate(${120*i})"/>`);
  const rings = repeat(13,i=>`<circle r="${46+4*i}"/>`);
  function reel(x, finish, edge, angle) {
    return `<g transform="translate(${x},144)" data-spool="">
      <circle r="133" fill="#fff" cy="2"/>
      <circle r="133" fill="url(#well)"/>
      <circle r="126" fill="#aab2bc"/>
      <circle class="pack" r="88" fill="#211e25"/>
      <g fill="none" stroke="#fff" stroke-width=".75" opacity=".14">${rings}</g>
      <circle r="119" stroke="${edge}" stroke-width="10" fill="none" cy="6"/>
      <g class="rotor" transform="rotate(${angle})">
        <g mask="url(#carve)">
          <circle r="124" fill="${edge}"/>
          <circle r="122" fill="url(#${finish})"/>
          <circle r="118" fill="none" stroke="white" stroke-width="1.6" opacity=".48"/>
          <circle r="112" fill="none" stroke="${edge}" opacity=".53"/>
          <circle r="110" fill="none" stroke="#fff" opacity=".36"/>
          <circle r="33" fill="none" stroke="white" opacity=".55" stroke-width="1.6"/>
          <g fill="none" stroke="${edge}" stroke-width="11">${windows}</g>
          <g fill="none" stroke="white" stroke-width="2" opacity=".67" transform="translate(0 4)">${windows}</g>
        </g>
        <path d="M-5-104H5L2-66H-2Z" transform="rotate(60)" fill="#fff"/>
        <g fill="none" stroke="white" stroke-width="2.6" opacity=".8">
          ${repeat(7,i=>`<path transform="rotate(${171+i*3})" d="M0-100v${i===3?17:10}"/>`)}
        </g>
        <circle r="27" fill="${edge}"/>
        <circle r="24" fill="url(#chrome)" stroke="#f3f5fa" stroke-width="1.5"/>
        <circle r="17.2" fill="#212635"/>
        <path d="M0-18V18M-18 0H18" stroke="#090d1b" stroke-width="3"/>
        <circle r="12" fill="url(#rim)"/>
        <circle r="9" fill="url(#metal)"/>
        <path d="M-7 0H7" stroke="#424656" stroke-width="3.5"/>
      </g>
    </g>`;
  }

  // The reel windows expose the changing radii of the two tape packs.
  deck.innerHTML = `<svg aria-hidden="true" viewBox="0 0 720 550" xmlns="http://www.w3.org/2000/svg">
    <defs>
      ${gradient('metal',['#fff','#f3f5f8','#d9dfe4','#fafafc','#d7dce5'])}
      ${gradient('shell',['#ffffff','#f9fafc','#eceff4','#dee4ed'])}
      ${gradient('side',['#5f6a80','#8993a2','#d3d8dd','#adb4c0','#697587','#424d65'],'')}
      ${gradient('rim',['#454a5a','#989fab','#e7ecf1','#565b6b','#21283b'])}
      ${gradient('chrome',['#f7fcff','#a0a3ac','#fafaff','#c2c9d0','#6d7283','#fff'])}
      ${gradient('well',['#3a4354','#a4aebd','#ebf0f5'])}
      ${gradient('cobalt',['#3c9bff','#1858ff','#1829e7','#141eb0'])}
      ${gradient('poppy',['#ffac37','#ff6a23','#ff3e18','#e4310d'])}
      ${gradient('screen',['#111825','#2a3341','#151c26'])}
      <mask id="carve" maskUnits="userSpaceOnUse" x="-126" y="-126" width="252" height="252">
        <circle r="125" fill="white"/>${windows}
      </mask>
      <filter id="cast" x="-40%" y="-55%" width="190%" height="235%"><feGaussianBlur stdDeviation="21"/></filter>
      <filter id="close" x="-35%" y="-55%" width="180%" height="230%"><feGaussianBlur stdDeviation="7"/></filter>
      <g id="guide">
        <circle r="15" fill="#9ba2af" cy="3"/>
        <circle r="14.5" fill="#161d29"/>
        <circle r="11.5" fill="url(#chrome)" cy="-2"/>
        <circle r="5" fill="#444956" cy="-2"/>
        <circle r="3" fill="url(#metal)" cy="-2"/>
      </g>
    </defs>
    <g transform="translate(354 257) rotate(-9) skewX(-4) scale(1 .955) translate(-290 -198)">
      <rect x="7" y="40" width="579" height="390" rx="43" fill="#253961" opacity=".24" filter="url(#cast)"/>
      <rect x="2" y="24" width="584" height="391" rx="43" fill="#101e3b" opacity=".31" filter="url(#close)"/>
      <rect x="4" y="21" width="580" height="392" rx="39" fill="#1b2438"/>
      <rect x="2" y="11" width="581" height="393" rx="39" fill="url(#side)" stroke="#586478"/>
      <rect x="1" y="6" width="580" height="391" rx="38" fill="#b6bfce"/>
      <rect width="580" height="391" rx="38" fill="url(#shell)" stroke="#c6cfdb" stroke-width="2"/>
      <rect x="2" y="2" width="576" height="387" rx="36" fill="none" stroke="#fff" stroke-width="3"/>
      <path class="thread" fill="none" stroke="#201c21" stroke-width="4"/>
      ${reel(151,'cobalt','#10199e',-22)}
      ${reel(429,'poppy','#b8250e',19)}
      <use href="#guide" x="61" y="283"/>
      <use href="#guide" x="519" y="283"/>
      <path d="M86 299H494" stroke="#353042" stroke-width="2"/>
      <g transform="translate(290 282)">
        <rect x="-85" y="-7" width="170" height="27" rx="8" fill="#606b7b"/>
        <rect x="-84" y="-11" width="168" height="27" rx="8" fill="url(#metal)" stroke="#8d97a8"/>
        <rect x="-56" y="-8" width="112" height="28" fill="url(#screen)" rx="5"/>
        <path d="M-37 1h74m-74 5h74m-74 5h74" stroke="#444e5e" stroke-width="2"/>
        <path d="M-5-4H5L0 3Z" fill="#ff6534"/>
        <use href="#guide" x="-70" y="3"/><use href="#guide" x="70" y="3"/>
      </g>
      <path d="M17 315h546" stroke="#bfc7d4" stroke-width="1.5"/><path d="M17 317h546" stroke="#fff"/>
      <text class="face" x="43" y="361" fill="#1c2636">Spool</text>
      <g transform="translate(148 336)">
        ${repeat(16,i=>`<rect x="${i*8}" width="4.4" height="31" fill="url(#rim)" rx="2.2"/>`)}
      </g>
      <rect x="315" y="330" width="224" height="46" rx="10" fill="#fff"/>
      <rect x="315" y="328" width="224" height="46" rx="10" fill="url(#rim)"/>
      <rect x="318" y="331" width="218" height="40" rx="8" fill="url(#screen)" stroke="#151a21" stroke-width="1.5"/>
      <text x="380" y="357" text-anchor="middle" class="stamp" fill="#ffbf60"></text>
      <path class="meter" fill="none" stroke="#ffad3c" stroke-width="3"/>
      <path d="M441 338v26" stroke="#5e6571"/>
      <text x="488" y="360" text-anchor="middle" class="digits" fill="#ffd596">00:00</text>
    </g>
  </svg>`;

  const [left, right] = deck.querySelectorAll('.rotor');
  const [supply, takeup] = deck.querySelectorAll('.pack');
  const digits = deck.querySelector('.digits');
  const thread = deck.querySelector('.thread');
  const meter = deck.querySelector('.meter');
  const stamp = deck.querySelector('.stamp');
  const levels = Array(25).fill(0);
  let position = .34, frame, drag, recording = false;
  const current = () => document.querySelector('audio[data-tape][src]');
  const clamp = n => Math.min(1,Math.max(0,n));
  const clock = s => [Math.floor(s/60), Math.floor(s%60)].map(n=>String(n).padStart(2,'0')).join(':');

  function display(progress, seconds = 0, duration = 0) {
    position = clamp(progress);
    // Area transfers between packs. At constant tape speed a smaller pack turns faster.
    const a = Math.sqrt(44**2 + (1-position)*9900);
    const b = Math.sqrt(44**2 + position*9900);
    supply.setAttribute('r',a);
    takeup.setAttribute('r',b);
    thread.setAttribute('d',`M${151-a} 144 L46 283 Q46 298 61 298 H519 Q534 298 534 283 L${429+b} 144`);
    if (!reduced.matches || drag) {
      const turns = duration ? Math.max(1,duration/4) : 2;
      left.setAttribute('transform',`rotate(${-22+(a-92)*turns*5.55})`);
      right.setAttribute('transform',`rotate(${19-(b-73)*turns*5.55})`);
    }
    const label = clock(seconds);
    if (digits.textContent !== label) digits.textContent = label;
    const percent = Math.round(100*position);
    deck.setAttribute('aria-valuenow',percent);
    deck.setAttribute('aria-valuetext',duration ? label+' of '+clock(duration) : percent+'% wound');
    const message = duration ? 'Drag a reel to seek' : 'Drag a reel to wind the tape';
    if (hint.textContent !== message) hint.textContent = message;
    const side = recording ? '' : current()?.dataset.passage || '';
    if (stamp.textContent !== side) stamp.textContent=side;
    if (side) {
      meter.setAttribute('d', 'M332 364h'+(position*97));
      return;
    }
    meter.setAttribute('d', levels.map((v,i)=>{
      const h = recording ? 1+v*13 : (i < Math.round(position*25) ? 9 : 1);
      return `M${332+i*4.05} ${351-h}v${2*h}`;
    }).join(''));
  }

  function update() {
    cancelAnimationFrame(frame);
    if (recording) return;
    const audio = current();
    if (!audio || !Number.isFinite(audio.duration) || !audio.duration) return;
    display(audio.currentTime/audio.duration,audio.currentTime,audio.duration);
    if (!audio.paused && !reduced.matches && deck.offsetWidth) frame=requestAnimationFrame(update);
  }

  function wind(value) {
    const audio = current();
    if (!audio || !(audio.duration>0) || !Number.isFinite(audio.duration)) return display(value);
    audio.currentTime = clamp(value)*audio.duration;
    audio.dispatchEvent(new Event('wind'));
    update();
  }

  deck.onpointerdown = e => {
    if (recording || !e.isPrimary || e.button!==0 || !e.target.closest('[data-spool]')) return;
    deck.setPointerCapture(e.pointerId);
    drag={x:e.clientX, position, width:deck.clientWidth*.65};
  };
  deck.onpointermove = e => {
    if (drag && e.isPrimary) wind(drag.position + (e.clientX-drag.x)/drag.width);
  };
  deck.onlostpointercapture = () => { drag=null; };
  deck.onkeydown = e => {
    if (recording) return;
    const value = {ArrowLeft:position-.05,ArrowDown:position-.05,ArrowRight:position+.05,
                   ArrowUp:position+.05,Home:0,End:1}[e.key];
    if (typeof value === 'number') {
      e.preventDefault();
      wind(value);
    }
  };

  for (const type of ['loadedmetadata','play','timeupdate','seeked','pause','emptied']) {
    document.addEventListener(type, e => {
      const audio = e.target;
      if (!(audio instanceof HTMLAudioElement) || recording) return;
      if (type==='emptied' && audio.hasAttribute('data-tape')) {
        delete audio.dataset.tape;
        display(.34);
      }
      if (type==='play' || (type==='loadedmetadata' && (!current() || audio.id==='player'))) {
        current()?.removeAttribute('data-tape');
        audio.dataset.tape='';
      }
      if (current()===audio) update();
    }, true);
  }
  window.spoolTape = {
    input(pcm, elapsed, duration) {
      if (!recording) {
        recording=true;
        drag=null;
        deck.setAttribute('aria-disabled','true');
      }
      let energy=0;
      for (const v of pcm) energy+=v*v;
      levels.shift();
      levels.push(pcm.length ? Math.min(1,Math.sqrt(energy/pcm.length)/5200) : 0);
      display(elapsed/duration,elapsed,duration);
    },
    release() {
      recording=false;
      drag=null;
      current()?.removeAttribute('data-tape');
      levels.fill(0);
      deck.removeAttribute('aria-disabled');
      display(.34);
    }
  };
  display(position);
})();
