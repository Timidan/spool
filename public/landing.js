'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const all = (selector,from = document) => Array.from(from.querySelectorAll(selector));
  const {wind, turnsOf, path, rope, ring:loop, fresh, sample, ease, out, long} = window.spoolThread;
  const coast = window.spoolCoast;
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const phone = matchMedia('(max-width:640px)');
  const clamp = (n,a = 0,b = 1) => Math.min(b,Math.max(a,n));
  const mix = (a,b,t) => a+(b-a)*t;
  const token = name => getComputedStyle(root).getPropertyValue(name).trim();
  const dark = () => root.dataset.theme === 'dark';

  // Measured from the recordings: loudness six times a second, and where each kept passage sits.
  const total = 27.585;
  const story = [56,94,84,52,59,59,3,45,64,59,90,75,65,46,39,39,44,42,25,33,56,50,20,76,67,35,42,49,20,18,1,0,0,56,66,77,57,48,50,47,32,21,7,69,79,79,54,73,38,39,36,25,1,1,47,66,51,56,67,47,53,43,64,78,79,55,39,40,27,32,35,34,41,29,8,1,0,12,89,93,88,56,38,41,20,15,73,72,54,9,54,35,68,48,2,71,74,65,62,52,38,52,46,38,69,46,23,40,25,2,1,11,100,53,65,49,47,47,54,51,55,27,12,77,42,50,77,69,30,42,34,37,28,2,1,69,77,65,42,71,58,40,70,29,9,86,77,43,50,47,35,10,1,21,79,66,58,35,33,73,71,53,41,30,9].map(n => n/100);
  const notes = [
    {length:20.523, keep:[6.144,13.269], at:[0,7.125], levels:[75,96,19,75,46,19,55,35,47,33,39,32,11,1,1,46,90,81,45,51,48,29,53,33,60,70,59,69,48,32,32,53,70,52,58,25,13,68,94,84,32,63,55,2,58,66,55,89,75,58,45,43,34,49,35,28,32,57,50,16,80,62,39,41,47,20,17,1,0,0,59,68,74,59,47,51,41,33,19,3,72,72,81,67,29,32,64,54,37,25,17,2,1,26,82,38,67,72,70,72,67,57,34,56,57,29,38,19,1,1,59,91,57,60,81,39,66,56,44,30,39,30,11]},
    {length:20.417, keep:[6.462,14.42], at:[7.125,15.083], levels:[52,65,82,68,65,10,70,44,45,66,67,28,29,40,47,39,27,8,1,0,49,71,57,61,73,56,70,69,45,67,54,42,41,35,34,25,51,23,11,69,67,80,68,63,53,36,43,26,17,1,1,77,21,49,79,32,59,51,53,74,85,48,59,20,43,19,35,42,39,25,28,1,1,4,61,93,92,79,36,43,39,8,53,73,68,36,9,76,82,74,85,61,40,40,55,49,63,42,31,37,23,11,1,1,57,72,75,61,54,60,36,50,32,55,31,86,48,59,47,58,29,17,15]},
    {length:19.35, keep:[6.848,19.35], at:[15.083,27.585], levels:[54,76,61,49,66,58,65,37,48,36,39,3,55,47,69,37,57,37,51,26,55,21,22,0,0,28,85,82,48,70,76,66,64,51,52,55,41,54,51,29,8,54,35,72,39,13,74,71,70,60,49,44,47,49,34,72,40,25,41,20,1,1,41,99,52,64,47,43,49,54,48,56,23,12,80,50,38,80,66,29,42,35,36,28,1,1,69,77,68,35,72,56,41,70,27,8,88,76,41,51,46,33,9,1,29,78,66,58,35,33,73,70,53,41,30,9]},
  ];
  for (const note of notes) note.levels = note.levels.map(n => n/100);
  let colors = [];
  const sourceAt = t => notes.findIndex(note => t < note.at[1]-.001);

  // ---- the bar
  const mast = document.querySelector('.mast');
  coast.toggle($('motion'));

  // ---- sound
  const audio = $('audio'), raw = $('raw'), seek = $('seek');
  const lines = all('.lines [data-at]'), now = $('now');
  const lineAt = t => lines.findLast(line => t >= Number(line.dataset.at)) || lines[0];
  let heard = 0;                          // audio clock, smoothed between timeupdate events
  const speaking = () => !audio.paused && !audio.ended;
  const failed = error => { if (error.name !== 'AbortError') $('audioError').textContent = 'Couldn’t play the example. Press play to try again.'; };
  const start = () => { $('audioError').textContent = ''; raw.pause(); audio.play().catch(failed); };
  function read() {
    const t = audio.currentTime, on = speaking(), line = lineAt(t);
    if (now.textContent !== line.textContent) {
      now.textContent = line.textContent;
      now.dataset.from = line.dataset.from;
      if (on && !reduced.matches) now.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:340,easing:'cubic-bezier(.2,.8,.24,1)'});
    }
    seek.value = t;
    seek.setAttribute('aria-valuetext',Math.floor(t)+' of 28 seconds');
    follow();
  }
  function state() {
    const on = speaking();
    $('hear').classList.toggle('playing',on);
    $('toggle').classList.toggle('playing',on);
    $('hear').querySelector('span').textContent = on ? 'Pause' : 'Hear an example';
    $('toggle').setAttribute('aria-label',(on ? 'Pause' : 'Play')+' the story');
    now.hidden = $('sample').hidden = !on;
    document.querySelector('.cover').classList.toggle('speaking',on);
    read();
    hero.gust = on ? .5 : 0;
    wake();
  }
  audio.ontimeupdate = read;
  audio.onplay = audio.onpause = state;
  audio.onended = () => { audio.currentTime = 0; state(); };
  $('hear').onclick = $('toggle').onclick = () => speaking() ? audio.pause() : start();
  seek.oninput = () => { audio.currentTime = heard = seek.valueAsNumber; read(); wake(); };
  const rawButtons = all('.coil');
  let rawNote = -1;
  rawButtons.forEach((button,i) => button.onclick = () => {
    if (rawNote === i && !raw.paused) return raw.pause();
    audio.pause();
    if (rawNote !== i) { raw.src = '/note-'+(i+1)+'.mp3'; rawNote = i; }
    raw.play().catch(failed);
  });
  raw.onplay = raw.onpause = raw.onended = () => {
    rawButtons.forEach((button,i) => {
      const on = i === rawNote && !raw.paused;
      button.classList.toggle('playing',on);
      button.setAttribute('aria-label',(on ? 'Pause ' : 'Play ')+button.textContent.trim());
    });
    wake();
  };

  // ---- the first screen: the scarf writes the line under "voice", and the story travels along it
  const pick = (w,h) => w/h <= .72 ? 'tall' : w/h <= 1.05 ? 'square' : 'wide';
  const focus = (w,h) => w/h > 1.7 ? [.5,.82] : [w/h < 1.45 && w/h > 1.05 ? .7 : .5,1];
  const heroStage = document.querySelector('.hero'), heroRope = heroStage.querySelector('.rope');
  const hero = coast.mount(heroStage.querySelector('.scenery'),{choose:pick,focus,dusk:dark() ? 1 : 0});
  let scarf, tail = 0, born;
  function layScarf() {
    const box = heroStage.getBoundingClientRect(), word = $('voice').getBoundingClientRect();
    const [x,y] = hero.at('tip'), W = box.width, small = phone.matches;
    const right = word.right-box.left, left = word.left-box.left, wide = right-left, tall = word.height;
    const base = word.bottom-box.top-tall*(small ? .1 : .115);
    // Out from the scarf, up the open side of the page, once around, then under the word.
    const edge = small ? W-9 : Math.min(W-28,x+W*.1), r = small ? Math.min(23,(W-right)*.2) : W*.024;
    const lx = small ? mix(right,W,.6) : mix(right,edge,.62), ly = small ? base-tall*.42 : base+(y-base)*.36;
    const rise = small ? [[edge-1,mix(y,ly,.32)],[edge,mix(y,ly,.62)]] : [[edge,mix(y,ly,.42)]];
    scarf = path([[x,y],[mix(x,edge,.62),y-(y-ly)*.07],...rise,
      ...loop(lx,ly,r,-.02,-1.28,r*.16),
      [right+(small ? 12 : 34),base+(small ? 1 : 2)],[mix(right,left,.3),base+(small ? 1 : -3)],[mix(right,left,.72),base+(small ? 4 : 3)],[left-(small ? 2 : 6),base+(small ? 8 : 13)]],small ? 4 : 5);
    // A tight loop can't carry a big wave without crumpling, so the sound runs small through it.
    const near = scarf.points.map(([px,py],i) => Math.hypot(px-lx,py-ly) < r*1.7 ? i/scarf.points.length : -1).filter(i => i >= 0);
    scarf.loop = [near[0],near.at(-1)];
    scarf.word = 1-(wide+(small ? 14 : 40))/scarf.length;
  }
  function drawHero(t) {
    if (!scarf) return;
    const ctx = fresh(heroRope), live = speaking() || audio.currentTime > 0 && !audio.ended && heard > 0;
    born ??= t;
    const moving = coast.moving();
    const shown = moving ? ease((t-born-.15)/1.5) : 1;
    const on = speaking(), tall = phone.matches ? 13 : 24, red = token('--voice');
    tail = mix(tail,on ? 1 : 0,.09);
    if (on) heard = mix(heard+1/60,audio.currentTime,.12); else heard = audio.currentTime;
    const delay = 1.5;                    // seconds a sound needs to travel from the scarf to the word
    rope(ctx,scarf,{shown, line:phone.matches ? 3.6 : 5.5,
      color:s => { if (!live || tail < .04) return red; const at = heard-s*delay; return at <= 0 ? red : colors[sourceAt(at)] ?? red; },
      offset:s => {
        const ends = Math.min(1,s*9)*Math.min(1,(1-s)*16);
        const sway = moving ? Math.sin(s*9-t*1.5)*4.5*Math.sin(Math.PI*Math.min(1,s/scarf.word)) : 0;
        const at = heard-s*delay, loud = at > 0 ? sample(story,at/total) : 0;
        const [a,b] = scarf.loop, away = Math.max(a-s,s-b,0);
        const calm = s > scarf.word ? .42 : mix(.2,1,ease(away/.07));
        return ends*((s > scarf.word ? 0 : sway)*(1-tail*.6)+tail*loud*tall*calm*Math.sin(s*scarf.length/(phone.matches ? 3.6 : 5.2)-t*9));
      }});
  }
  hero.onframe = drawHero;
  hero.onresize = () => { layScarf(); drawHero(hero.time); };

  // ---- how it works: three notes, wound up as they are in the journal, unwind into one story
  const how = $('how'), stage = how.querySelector('.stage'), yarn = how.querySelector('.yarn');
  const steps = all('.step',how), tale = how.querySelector('.story');
  const UNWIND = [.46,.68], SWEEP = [.68,.94];
  let place, film = false, p = 0, sweep = 0;
  function measure() {
    film = !reduced.matches && innerHeight >= 480;
    root.classList.toggle('film',film);
    colors = [0,1,2].map(i => token('--note-'+i));
    const base = stage.getBoundingClientRect(), local = node => { const r = node.getBoundingClientRect(); return {x:r.left-base.left+r.width/2, y:r.top-base.top+r.height/2, w:r.width, h:r.height}; };
    place = {coils:rawButtons.map(button => local(button.querySelector('i'))), story:local(tale.querySelector('.wave'))};
  }
  const show = (node,amount,shift = 0) => { node.style.opacity = amount; node.style.transform = shift ? 'translateY('+shift.toFixed(1)+'px)' : ''; node.style.visibility = amount < .01 ? 'hidden' : ''; };
  // One line at a time: the one being played, or the one the scroll has reached.
  const begun = () => speaking() || audio.currentTime > 0 && audio.currentTime < total;
  const clock = () => begun() ? heard : sweep*total;
  function follow() {
    const line = lineAt(Math.min(clock(),total-.01));
    for (const each of lines) each.toggleAttribute('data-now',each === line);
  }
  // What the film is not showing can't be clicked, but the Tab key still finds it and takes the film there.
  const reach = (node,amount) => { node.style.opacity = amount; node.style.pointerEvents = amount < .5 ? 'none' : ''; };
  const turnTo = (node,at) => node.addEventListener('focusin',() => {
    if (film && node.style.opacity < .5) requestAnimationFrame(() => scrollTo({top:how.getBoundingClientRect().top+scrollY+(how.offsetHeight-innerHeight)*at, behavior:'instant'}));
  });
  turnTo(tale,.97); for (const button of rawButtons) turnTo(button,.1);
  function act() {
    if (!film) { for (const node of [...steps,tale,...rawButtons]) node.style.cssText = ''; return; }
    const box = how.getBoundingClientRect();
    p = clamp(-box.top/(box.height-innerHeight));
    // One heading leaves before the next arrives.
    const leave = at => ease((p-at)/.03), come = at => out((p-at-.028)/.04), a = come(.18), b = come(.44);
    show(steps[0],1-leave(.18),-22*leave(.18)); show(steps[1],Math.min(a,1-leave(.44)),26*(1-a)-22*leave(.44)); show(steps[2],b,26*(1-b));
    const gone = ease((p-.43)/.05), told = ease((p-SWEEP[0]+.03)/.04);
    for (const button of rawButtons) reach(button,1-gone);
    sweep = clamp((p-SWEEP[0])/(SWEEP[1]-SWEEP[0]));
    reach(tale,told);
    follow();
  }
  function drawYarn() {
    if (!place) return;
    const ctx = fresh(yarn), small = phone.matches, end = place.story;
    const enter = film ? clamp(1.2-how.getBoundingClientRect().top/innerHeight) : 1, chosen = film ? ease((p-.2)/.12) : 0;
    const coil = (note,i,k,alpha) => {
      const {x,y,w} = place.coils[i], [a,b] = note.keep.map(n => n/note.length), wide = end.w*(note.at[1]-note.at[0])/total/(b-a);
      wind(ctx,note.levels,{x, y, r:w*.215, gap:w*.062, amp:w*.036, line:small ? 2.6 : 3.4, pitch:small ? 4.4 : 6, turns:turnsOf(note.length)*1.5, color:colors[i], alpha:s => alpha(s,s >= a && s <= b,(s-a)/(b-a)), k,
        to:{x:end.x-end.w/2+end.w*note.at[0]/total-wide*a, y:end.y, w:wide, h:end.h}});
    };
    const at = clock()/total, told = begun() || film && sweep > 0 && sweep < 1;
    const line = (note,i) => coil(note,i,1,(s,kept,part) => !kept ? 0 : told && mix(note.at[0],note.at[1],part)/total > at ? .36 : 1);
    notes.forEach((note,i) => {
      const k = film ? clamp((p-UNWIND[0]-i*.02)/(UNWIND[1]-UNWIND[0]-.04)) : 0;
      if (k >= 1) return line(note,i);
      // Each winds itself up as it comes into view; picking dims what the story leaves out.
      const drawn = film ? ease(enter*1.8-i*.25) : 1, played = rawNote === i && raw.currentTime > 0 && !raw.ended ? raw.currentTime/note.length : 1;
      ctx.save(); ctx.translate(place.coils[i].x,place.coils[i].y); ctx.rotate((drawn-1)*2.4); ctx.translate(-place.coils[i].x,-place.coils[i].y);
      coil(note,i,k,(s,kept) => s > drawn ? 0 : (s > played ? .35 : 1)*(kept ? 1 : mix(1,.16,chosen)*(1-ease(k*4))));
      ctx.restore();
      if (!film) line(note,i);
    });
    if (told) { ctx.fillStyle = token('--ink'); ctx.beginPath(); ctx.roundRect(end.x-end.w/2+end.w*at-1.5,end.y-end.h/2-4,3,end.h+8,1.5); ctx.fill(); }
  }

  // ---- where the notes go: the thread passes each stop with a turn around it
  const route = document.querySelector('.route'), line = $('line'), linePath = line.querySelector('path');
  let lineLength = 0, stops = [];
  function layLine() {
    const w = line.clientWidth, top = route.getBoundingClientRect().top, r = w > 60 ? 15 : 10, x = w*.42;
    stops = all('h3',route).map(h => { const b = h.getBoundingClientRect(); return b.top-top+Math.min(b.height,w > 60 ? 46 : 32)/2; });
    const through = [[x,Math.max(-r*4,stops[0]-r*6)]];
    stops.forEach((stop,i) => {
      const before = i ? stops[i-1]+r*2 : through[0][1], side = i%2 ? 1 : -1;
      if (i) through.push([x+side*w*.13,mix(before,stop,.38)],[x-side*w*.08,mix(before,stop,.7)]);
      through.push(...loop(x,stop,r,-.04,1.1,r*.12),[x+r*.3,stop+r*2.4]);
    });
    linePath.setAttribute('d','M'+path(through,4).points.map(([px,py]) => px.toFixed(1)+' '+py.toFixed(1)).join('L'));
    lineLength = linePath.getTotalLength();
    linePath.style.strokeDasharray = lineLength;
  }
  function drawLine() {
    const box = route.getBoundingClientRect();
    const at = reduced.matches ? 1 : clamp((innerHeight*.72-box.top)/box.height);
    linePath.style.strokeDashoffset = lineLength*(1-at);
  }

  // ---- the end of the day
  const dusk = document.querySelector('.dusk'), view = dusk.querySelector('.view'), duskRope = view.querySelector('.rope');
  const evening = coast.mount(view.querySelector('.scenery'),{choose:pick,focus,dusk:dark() ? 1 : 0});
  const ring = view.querySelector('.mic'), flight = view.querySelector('.flight');
  let wound, turn = 0;
  function layDusk() {
    const box = view.getBoundingClientRect(), m = ring.getBoundingClientRect(), [x,y] = evening.at('tip');
    const cx = m.left-box.left+m.width/2, cy = m.top-box.top+m.height/2, r = m.width/2+(phone.matches ? 7 : 10);
    // Around the microphone, each turn a little tighter than the last.
    const small = phone.matches, edge = small ? box.width-8 : Math.min(box.width-26,x+box.width*.09), turns = small ? 2.4 : 2.7, count = Math.round(turns*10);
    const through = [[x,y],[mix(x,edge,.6),y-(y-cy)*.05],[edge,mix(y,cy,.34)],[mix(cx+r,edge,small ? .72 : .62),mix(y,cy,small ? .72 : .66)]];
    for (let i = 0; i <= count; i++) {
      const a = -.35+i/10*Math.PI*2, R = r+(1-i/count)*(small ? 19 : 30);
      through.push([cx+Math.cos(a)*R,cy+Math.sin(a)*R]);
    }
    wound = path(through,4);
  }
  function drawDusk(t) {
    if (!wound) return;
    const ctx = fresh(duskRope);
    rope(ctx,wound,{shown:turn, line:phone.matches ? 3.6 : 5.5, color:token('--voice') === '' ? '#e2432a' : evening.dusk > .5 ? '#ff7a5c' : '#e2432a',
      offset:s => coast.moving() ? Math.sin(s*14-t*1.6)*4*Math.max(0,1-s*2.4)*Math.min(1,s*14) : 0});
  }
  evening.onframe = drawDusk;
  evening.onresize = () => { layDusk(); drawDusk(evening.time); };
  // Night comes down from the top, so text changes colour when the sky behind it has turned.
  const nightAt = node => {
    const box = view.getBoundingClientRect(), r = node.getBoundingClientRect();
    return ease(evening.dusk*1.7-(r.top+r.height/2-box.top)/box.height*.7) > .44;
  };
  function fall() {
    const box = dusk.getBoundingClientRect(), at = clamp(-box.top/(box.height-innerHeight));
    if (!dark()) evening.night(ease((at-.06)/.5),true);
    for (const each of view.querySelectorAll('h2,#another')) each.toggleAttribute('data-night',nightAt(each));
    turn = reduced.matches ? 1 : ease((at-.3)/.6);
    if (!reduced.matches) flight.style.translate = '0 '+mix(phone.matches ? 14 : 26,phone.matches ? 2 : -22,at).toFixed(1)+'svh';
    if (!coast.moving()) drawDusk(evening.time);
  }

  // The same questions the journal asks.
  const prompts = ['What do you want to remember?','What made you laugh today?','Which sound reminds you of home?',
    'What’s something you almost said?','What did you notice on your way home?','What are you looking forward to?'];
  let prompt = 0;
  $('another').onclick = () => {
    const h = $('question');
    prompt = (prompt+1)%prompts.length;
    h.replaceChildren(...prompts[prompt].split(' ').flatMap((word,i) => {
      const span = document.createElement('span');
      span.textContent = word; span.className = 'word';
      if (!reduced.matches) span.animate([{opacity:0,transform:'translateY(.45em) rotate(3deg)'},{opacity:1,transform:'none'}],
        {duration:520,delay:i*55,fill:'backwards',easing:'cubic-bezier(.2,.8,.24,1)'});
      return i ? [' ',span] : [span];
    }));
  };

  const clouds = all('.cloud');

  // ---- the last word: three notes run in and wind up as the logo
  const signoff = document.querySelector('.signoff'), sign = signoff.querySelector('img'), name = signoff.querySelector('span');
  if (coast.moving()) {
    sign.style.visibility = 'hidden'; name.style.opacity = 0;
    new IntersectionObserver((seen,watch) => {
      if (!seen.some(each => each.isIntersecting)) return;
      watch.disconnect();
      const style = getComputedStyle(signoff);
      if (!coast.moving()) { sign.style.visibility = name.style.opacity = ''; return; }
      long(sign,name,notes.map((note,i) => ({levels:note.levels,color:style.getPropertyValue('--note-'+i)})));
    },{threshold:.7}).observe(signoff);
  }

  // ---- one loop, only while something needs it
  const grounds = all('[data-ground]');
  function bar() {
    const ground = grounds.findLast(g => g.getBoundingClientRect().top <= 40) || grounds[0];
    const painted = ground === heroStage || ground === dusk;
    const night = ground.dataset.ground === 'night' || ground === dusk && nightAt(mast) || dark() && painted;
    mast.dataset.on = night ? 'night' : ground.dataset.ground;
    // Over the hills the bar needs a ground of its own.
    mast.toggleAttribute('data-solid',painted && ground.getBoundingClientRect().bottom < innerHeight*.66 || ground.dataset.ground === 'night');
    mast.toggleAttribute('data-past',heroStage.getBoundingClientRect().bottom < innerHeight*.35);
  }
  let frame;
  function step() {
    frame = 0;
    if (speaking()) { read(); if (hero.at && heroStage.getBoundingClientRect().bottom <= 0) heard = audio.currentTime; }
    else heard = audio.currentTime;
    if (!reduced.matches) clouds.forEach((cloud,i) => { cloud.style.translate = (p*(i ? -16 : 11)).toFixed(2)+'vw 0'; });
    act(); drawYarn(); drawLine(); fall(); bar();
    if (!coast.moving()) drawHero(hero.time);
    if (speaking() || !raw.paused) wake();
  }
  function wake() { frame ||= requestAnimationFrame(step); }
  function relay() { measure(); act(); layScarf(); layLine(); layDusk(); wake(); }
  addEventListener('scroll',wake,{passive:true});
  addEventListener('resize',relay);
  reduced.addEventListener('change',relay);
  $('motion').addEventListener('click',wake);
  new MutationObserver(() => {
    hero.night(dark() ? 1 : 0); if (dark()) evening.night(1);
    colors = [0,1,2].map(i => token('--note-'+i)); wake();
  }).observe(root,{attributes:true,attributeFilter:['data-theme']});
  state();
  document.fonts.ready.then(relay);
})();
