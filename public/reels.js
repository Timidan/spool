// A length of thread on two spools, driven by the existing player or by the capture clock. No audio is fetched here.
(() => {
  'use strict';
  const deck = document.querySelector('.recorder');
  if (!deck) return;
  const {wave, path, rope, fresh} = window.spoolThread;
  const hint = deck.nextElementSibling.querySelector('span');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden','true');
  deck.replaceChildren(canvas);
  const REST = .34, TURNS = 8;
  const levels = new Float32Array(44), quiet = Float32Array.from(levels,(_,i) => .1+.05*Math.sin(i*1.7));
  let position = REST, frame, drag, recording = false;
  const current = () => document.querySelector('audio[data-tape][src]');
  const clamp = n => Math.min(1,Math.max(0,n));
  const clock = s => [Math.floor(s/60), Math.floor(s%60)].map(n => String(n).padStart(2,'0')).join(':');
  const color = () => getComputedStyle(deck).getPropertyValue('--voice').trim();

  // Thread leaves the left spool and arrives on the right one, so the two always add up to the same length.
  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    const pen = fresh(canvas), hub = w*.062, gap = w*.0142, line = w*.0098, y = h*.5;
    const spool = (cx,turns,side) => {
      const count = Math.ceil(turns*16), end = hub+gap*turns, spin = side*position*TURNS*Math.PI*2;
      const points = Array.from({length:count+1},(_,i) => {
        const a = Math.PI/2-side*(turns*i/count)*Math.PI*2, r = end-gap*turns*i/count;
        return [cx+Math.cos(a)*r,y+Math.sin(a)*r];
      });
      rope(pen,path(points,4),{line, color:color(), offset:() => 0});
      // The hub shows which way it turns.
      pen.fillStyle = color();
      pen.beginPath(); pen.arc(cx,y,hub*.72,0,7); pen.fill();
      pen.fillStyle = getComputedStyle(document.body).backgroundColor;
      for (let i = 0; i < 3; i++) { const a = spin+i*Math.PI*2/3; pen.beginPath(); pen.arc(cx+Math.cos(a)*hub*.38,y+Math.sin(a)*hub*.38,hub*.14,0,7); pen.fill(); }
      return [cx,y+end];
    };
    const [ax,ay] = spool(w*.21,1+(1-position)*(TURNS-1),-1), [bx,by] = spool(w*.79,1+position*(TURNS-1),1);
    const low = h*.86, a = w*.3, b = w*.7;
    for (const [from,to] of [[[ax,ay],[a,low]],[[b,low],[bx,by]]])
      rope(pen,path([from,[from[0]+(to[0]-from[0])*.5,from[1]+(to[1]-from[1])*(from[1] < to[1] ? .75 : .25)],to],4),{line, color:color(), offset:() => 0});
    wave(pen,recording ? levels : quiet,{x:a, y:low, w:b-a, h:h*.22, color:color(), line, pitch:w*.0165});
  }

  function display(progress, seconds = 0, duration = 0) {
    position = clamp(progress);
    draw();
    const percent = Math.round(100*position);
    deck.setAttribute('aria-valuenow',percent);
    deck.setAttribute('aria-valuetext',duration ? clock(seconds)+' of '+clock(duration) : percent+'% wound');
    const message = recording ? '' : duration ? 'Drag to seek' : 'Drag to wind the thread';
    if (hint.textContent !== message) hint.textContent = message;
  }

  function update() {
    cancelAnimationFrame(frame);
    if (recording) return;
    const audio = current();
    if (!audio || !Number.isFinite(audio.duration) || !audio.duration) return;
    display(audio.currentTime/audio.duration,audio.currentTime,audio.duration);
    if (!audio.paused && !matchMedia('(prefers-reduced-motion: reduce)').matches && deck.offsetWidth) frame = requestAnimationFrame(update);
  }
  function wind(value) {
    const audio = current();
    if (!audio || !(audio.duration > 0) || !Number.isFinite(audio.duration)) return display(value);
    audio.currentTime = clamp(value)*audio.duration;
    update();
  }

  deck.onpointerdown = e => {
    if (recording || !e.isPrimary || e.button !== 0) return;
    deck.setPointerCapture(e.pointerId);
    drag = {x:e.clientX, position, width:deck.clientWidth*.65};
  };
  deck.onpointermove = e => { if (drag && e.isPrimary) wind(drag.position+(e.clientX-drag.x)/drag.width); };
  deck.onlostpointercapture = () => { drag = null; };
  deck.onkeydown = e => {
    if (recording) return;
    const value = {ArrowLeft:position-.05,ArrowDown:position-.05,ArrowRight:position+.05,ArrowUp:position+.05,Home:0,End:1}[e.key];
    if (typeof value === 'number') { e.preventDefault(); wind(value); }
  };

  for (const type of ['loadedmetadata','play','timeupdate','seeked','pause','emptied']) {
    document.addEventListener(type, e => {
      const audio = e.target;
      if (!(audio instanceof HTMLAudioElement) || recording) return;
      if (type === 'emptied' && audio.hasAttribute('data-tape')) { delete audio.dataset.tape; display(REST); }
      if (type === 'play' || (type === 'loadedmetadata' && (!current() || audio.id === 'player'))) {
        current()?.removeAttribute('data-tape');
        audio.dataset.tape = '';
      }
      if (current() === audio) update();
    }, true);
  }
  window.spoolTape = {
    input(pcm, elapsed, duration, level) {
      if (!recording) { recording = true; drag = null; deck.setAttribute('aria-disabled','true'); }
      let energy = 0;
      for (const v of pcm) energy += v*v;
      levels.copyWithin(0,1);
      levels[levels.length-1] = level ?? (pcm.length ? Math.min(1,Math.sqrt(energy/pcm.length)/5200) : 0);
      display(elapsed/duration,elapsed,duration);
    },
    release() {
      recording = false;
      drag = null;
      current()?.removeAttribute('data-tape');
      levels.fill(0);
      deck.removeAttribute('aria-disabled');
      display(REST);
    }
  };
  new ResizeObserver(draw).observe(deck);
  new MutationObserver(draw).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  display(REST);
})();
