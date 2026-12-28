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
  const total = 27.14;
  const story = [5,64,77,69,76,74,42,81,74,79,17,15,7,38,73,94,59,63,77,51,67,69,10,6,2,22,18,69,70,80,50,26,1,64,64,96,79,16,0,13,70,67,63,85,89,93,26,0,0,17,49,48,55,91,49,7,0,0,27,47,89,88,62,79,50,88,87,86,42,37,59,77,70,77,62,69,51,2,0,6,22,83,95,70,96,96,80,96,92,72,23,0,0,0,7,69,75,72,59,73,70,13,0,10,84,96,66,75,70,52,8,8,6,70,64,79,85,81,41,14,85,57,87,69,79,55,0,0,3,95,65,63,68,0,2,5,4,77,55,70,11,8,65,56,62,64,50,7,6,5,80,86,41,0,0,0,75,70,51,96,89,23,5].map(n => n/100);
  // skip is a stretch the story left out from the middle of a note. The coil leaves it out too.
  const notes = [
    {length:19.114, keep:[8.68,12.84], at:[0,4.16], levels:[0,15,75,62,37,31,25,27,39,47,82,78,69,12,3,0,3,0,0,0,0,43,67,85,55,69,48,10,15,8,3,34,88,58,66,87,54,52,28,64,75,68,96,77,66,70,57,68,37,20,11,7,2,45,73,92,90,96,52,85,50,59,17,10,4,14,56,94,73,61,90,48,45,58,9,4,2,1,46,96,88,41,93,45,67,38,33,5,3,2,6,95,96,79,10,8,3,2,90,88,93,83,82,58,49,85,33,59,41,35,2,0,0,0,0]},
    {length:13.562, skip:[4.2,8.6], keep:[0.2,9.26], at:[4.16,13.22], levels:[0,15,15,55,70,68,76,22,5,23,65,96,82,20,0,7,67,74,58,81,90,96,47,3,0,31,41,44,87,91,26,6,0,0,34,43,95,77,62,60,69,83,96,80,15,41,58,82,65,78,53,79,32,2,0,59,59,15,63,63,75,79,70,73,90,31,1,9,27,75,28,84,74,56,79,71,29,0,0,0,0]},
    {length:14.59, skip:[2.46,4.92], keep:[0.04,13.96], at:[13.22,27.14], levels:[4,30,65,88,60,87,92,64,80,96,62,13,0,0,0,6,61,96,83,44,84,57,8,2,30,93,86,44,58,67,34,6,6,21,59,71,94,88,94,14,48,71,36,88,48,96,35,0,0,52,94,56,82,67,2,3,4,13,79,82,70,8,7,78,62,54,59,36,5,5,5,93,72,18,0,0,49,61,79,57,95,83,19,5,6,3,0]}
  ];
  for (const note of notes) note.levels = note.levels.map(n => n/100);
  let colors = [];
  const without = (skip,t) => skip ? t-clamp(t-skip[0],0,skip[1]-skip[0]) : t;
  const sourceAt = t => notes.findIndex(note => t < note.at[1]-.001);

  // Someone who has a Spool on this device goes back to it.
  try {
    if (localStorage.getItem('spool-spoken')) {
      document.querySelector('.open').textContent = document.querySelector('.button.primary span').textContent = 'Open your Spool';
      document.querySelector('a.mic').setAttribute('aria-label','Open your Spool');
    }
  } catch {}

  // ---- the bar
  const mast = document.querySelector('.mast');
  coast.toggle($('motion'));

  // ---- sound
  const audio = $('audio'), raw = $('raw'), told = $('nightSound'), seek = $('seek');
  const lines = all('.lines [data-at]'), now = $('now');
  const lineAt = t => lines.findLast(line => t >= Number(line.dataset.at)) || lines[0];
  let heard = 0;                          // audio clock, smoothed between timeupdate events
  const speaking = () => !audio.paused && !audio.ended;
  const failed = error => { if (error.name !== 'AbortError') $('audioError').textContent = 'Couldn’t play the example. Press play to try again.'; };
  const start = () => { $('audioError').textContent = ''; raw.pause(); told.pause(); audio.play().catch(failed); };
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
  const rawButtons = all('.coil'), samples = all('[data-note]');
  let rawFrom;
  for (const button of samples) button.onclick = () => {
    if (rawFrom === button && !raw.paused) return raw.pause();
    audio.pause(); told.pause();
    if (rawFrom !== button) { raw.src = '/note-'+button.dataset.note+'.mp3'; rawFrom = button; }
    raw.play().catch(failed);
  };
  raw.onplay = raw.onpause = raw.onended = () => {
    for (const button of samples) {
      const on = button === rawFrom && !raw.paused;
      button.classList.toggle('playing',on);
      button.setAttribute('aria-label',(on ? 'Pause ' : 'Play ')+(button.dataset.name || button.textContent.trim()));
    }
    wake();
  };
  // How much of a note has been played, while it is the one that was tapped.
  const heardOf = button => rawFrom === button && raw.currentTime > 0 && !raw.ended ? raw.currentTime : null;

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
      const drawn = film ? ease(enter*1.8-i*.25) : 1, at = heardOf(rawButtons[i]), played = at === null ? 1 : without(note.skip,at)/note.length;
      ctx.save(); ctx.translate(place.coils[i].x,place.coils[i].y); ctx.rotate((drawn-1)*2.4); ctx.translate(-place.coils[i].x,-place.coils[i].y);
      coil(note,i,k,(s,kept) => s > drawn ? 0 : (s > played ? .35 : 1)*(kept ? 1 : mix(1,.16,chosen)*(1-ease(k*4))));
      ctx.restore();
      if (!film) line(note,i);
    });
    if (told) { ctx.fillStyle = token('--ink'); ctx.beginPath(); ctx.roundRect(end.x-end.w/2+end.w*at-1.5,end.y-end.h/2-4,3,end.h+8,1.5); ctx.fill(); }
  }

  // ---- one night, run for real: Spool gets five days and nobody tells it which belong together
  const bed = $('night'), yarnAtNight = bed.querySelector('.yarn'), turns = all('.turn',bed), reel = bed.querySelector('.reel'), line = reel.querySelector('.wave'), words = $('nightWords');
  // The five sample notes in full, measured like the ones above.
  const week = [
    {length:19.114, levels:[0,15,71,57,34,29,23,25,38,50,78,74,65,12,0,0,0,0,0,0,0,39,64,81,51,64,44,11,15,0,0,30,84,58,63,83,50,48,25,60,72,66,93,73,61,65,52,64,34,18,12,0,0,41,69,87,85,96,50,81,48,55,16,11,0,14,52,90,69,57,85,50,41,54,0,0,0,0,42,95,84,37,89,45,62,34,30,0,0,0,0,90,96,75,0,0,0,0,86,90,89,79,79,56,50,81,30,55,53,32,0,0,0,0,0]},
    {length:17.962, levels:[0,15,15,53,69,66,75,22,0,23,63,96,81,36,0,0,66,72,64,80,89,96,51,0,0,0,15,23,56,54,75,73,60,56,68,70,53,90,49,23,14,79,73,81,70,83,50,96,54,0,0,0,30,41,42,86,90,25,0,0,0,36,41,95,76,62,58,67,82,96,79,15,40,57,81,63,77,51,78,30,0,0,57,56,15,62,62,74,78,69,72,90,29,0,11,26,73,39,83,73,54,78,70,27,0,0,0,0]},
    {length:17.050, levels:[0,27,60,83,55,83,87,59,75,92,57,31,0,0,0,0,54,24,92,74,18,56,13,66,48,80,58,0,0,0,0,57,94,78,47,80,55,26,16,36,88,82,41,54,62,31,0,0,20,55,66,90,83,89,13,44,66,32,84,44,92,31,0,0,48,90,55,79,62,0,0,0,13,75,79,65,0,0,73,60,50,55,33,0,0,0,89,67,17,0,0,45,58,75,58,90,78,18,0,0,0,0]},
    {length:9.597, levels:[74,60,24,0,59,93,76,82,65,96,80,79,78,77,38,15,54,88,64,68,39,0,12,58,85,62,80,77,85,74,68,42,63,26,0,0,73,69,77,70,75,40,21,12,53,96,53,89,88,67,89,66,55,75,87,50,14,0]},
    {length:9.792, levels:[58,71,69,78,79,66,55,28,0,0,0,0,0,0,45,62,81,62,86,66,74,75,41,37,0,0,0,49,79,70,91,60,91,90,64,13,0,0,0,0,0,41,61,62,96,57,83,48,17,0,0,30,51,69,54,68,34,37,0]},
  ];
  for (const note of week) note.levels = note.levels.map(n => n/100);
  const tints = ['#8fb1ff','#c3a0f5','#ffc457','#f29be0','#4fd3b8'];
  const above = coast.mount(bed.querySelector('.scenery'),{choose:pick,focus,dusk:1});
  const isoOf = ago => { const day = new Date(); day.setUTCDate(day.getUTCDate()-ago); return day.toISOString().slice(0,10); };
  const lit = turns.map(() => 1), goal = turns.map(() => 1);
  let tale2, unwound = 0, running = false, toldNow = -1;
  turns.forEach((button,i) => {
    button.dataset.day = isoOf(button.dataset.ago);
    button.querySelector('span').textContent = window.spoolNight.dayOf(button.dataset.day);
    button.setAttribute('aria-label','Play '+button.dataset.name);
    button.style.setProperty('--from',tints[i]);
  });
  const only = keep => turns.forEach((button,i) => { goal[i] = keep(button) ? 1 : .3; });
  function drawNight() {
    if (!turns.length || !reel.clientWidth) return;
    const ctx = fresh(yarnAtNight), base = bed.getBoundingClientRect(), small = phone.matches, box = line.getBoundingClientRect(), long = box.width;
    const swift = coast.moving() ? .09 : 1;
    if (tale2) unwound = Math.min(1,unwound+(coast.moving() ? .011 : 1));
    turns.forEach((button,i) => {
      lit[i] = mix(lit[i],goal[i],swift);
      const at = button.querySelector('i').getBoundingClientRect(), {levels, length} = week[button.dataset.note-1];
      const where = {x:at.left-base.left+at.width/2, y:at.top-base.top+at.height/2, r:at.width*.2, gap:at.width*.058, amp:at.width*.036, line:small ? 2 : 3, pitch:small ? 3.6 : 5.4, turns:turnsOf(length)*1.5, color:tints[i]};
      const heardAt = heardOf(button);
      const parts = tale2 ? tale2.parts.filter(part => part.file === 'note-'+button.dataset.note+'.mp3') : [];
      if (unwound < 1) wind(ctx,levels,{...where, alpha:s => (heardAt !== null && s > heardAt/length ? .35 : 1)*lit[i]*(tale2 ? 1-ease(unwound*3) : 1)});
      // What it kept leaves the spool and lies down where it is heard in the story.
      for (const part of parts) {
        const a = part.from_s/length, b = part.to_s/length, wide = long*(part.end_s-part.start_s)/tale2.duration_s/(b-a);
        const from = long*part.start_s/tale2.duration_s, gone = told.currentTime > 0 ? told.currentTime : tale2.duration_s;
        wind(ctx,levels,{...where, k:unwound, alpha:s => s < a || s > b ? 0 : part.start_s+(s-a)/(b-a)*(part.end_s-part.start_s) > gone ? .4 : 1,
          to:{x:box.left-base.left+from-wide*a, y:box.top-base.top+box.height/2, w:wide, h:box.height}});
      }
    });
    if (tale2 && told.currentTime > 0) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(box.left-base.left+long*told.currentTime/tale2.duration_s-1.5,box.top-base.top-4,3,box.height+8,1.5); ctx.fill(); }
  }
  above.onframe = drawNight; 
  // On a phone the camera looks up once the night begins, so the words have the sky to themselves.
  let dreaming = false;
  const raise = now => above.look(bed.clientHeight*(!phone.matches ? .1 : dreaming ? .44 : .06),now);
  above.onresize = () => { raise(!dreaming); drawNight(); };
  function followNight() {
    if (!tale2) return;
    const i = tale2.parts.findLastIndex(part => told.currentTime >= part.start_s), part = tale2.parts[Math.max(0,i)];
    $('nightSeek').value = told.currentTime;
    $('nightSeek').setAttribute('aria-valuetext',Math.floor(told.currentTime)+' of '+Math.round(tale2.duration_s)+' seconds');
    if (i === toldNow) return;
    toldNow = i;
    words.textContent = part.text;
    words.style.setProperty('--from',tints[turns.findIndex(button => part.file === 'note-'+button.dataset.note+'.mp3')]);
    if (i >= 0 && coast.moving()) words.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:340,easing:'cubic-bezier(.2,.8,.24,1)'});
  }
  told.ontimeupdate = () => { followNight(); if (!coast.moving()) drawNight(); };
  told.onplay = told.onpause = () => { const on = !told.paused && !told.ended; $('nightPlay').classList.toggle('playing',on); $('nightPlay').setAttribute('aria-label',(on ? 'Pause' : 'Play')+' the story'); followNight(); };
  told.onended = () => { told.currentTime = 0; told.onpause(); };
  $('nightSeek').oninput = event => { told.currentTime = event.target.valueAsNumber; followNight(); drawNight(); };
  $('nightPlay').onclick = () => { if (!told.paused) return told.pause(); audio.pause(); raw.pause(); told.play().catch(() => { $('nightNote').textContent = 'Couldn’t play the story. Press play to try again.'; }); };
  const swap = (node,text) => { node.textContent = text; if (coast.moving()) node.animate([{opacity:0,transform:'translateY(12px)'},{opacity:1,transform:'none'}],{duration:520,easing:'cubic-bezier(.2,.8,.24,1)'}); };
  async function runNight() {
    if (running) return;
    running = true;
    dreaming = true; raise();
    const button = $('runNight'), note = $('nightNote'), label = button.querySelector('span'), seen = new Set();
    let tell = window.spoolNight.teller($('nightSteps'),coast.moving), missed = false;
    raw.pause(); audio.pause(); told.pause(); told.removeAttribute('src');
    if (tale2) { tale2 = null; unwound = 0; toldNow = -1; $('nightTitle').textContent = 'While you sleep, Spool listens.'; }
    $('why').textContent = ''; line.hidden = $('nightPlay').hidden = words.hidden = true; reel.classList.remove('spun');
    note.textContent = 'Sample week, synthetic voice. The night is real.';
    button.hidden = false; button.setAttribute('aria-disabled','true'); label.textContent = 'Listening…';
    only(() => false); drawNight();
    try {
      const response = await fetch('/api/night/sample',{method:'POST', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(110000)});
      if (!response.ok) throw Object.assign(new Error((await response.json().catch(() => ({}))).detail),{name:'Refused'});
      const end = await window.spoolNight.follow(response,step => {
        if (step.do === 'replay') { note.textContent = 'Sample week, synthetic voice. This is the last real night, from '+new Date(step.when).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+'.'; seen.clear(); only(() => false); tell = window.spoolNight.teller($('nightSteps'),coast.moving); return; }
        if (step.do === 'read') seen.add(step.day);
        only(own => step.do === 'cut' || step.do === 'made' ? step.days.includes(own.dataset.day) : seen.has(own.dataset.day));
        tell(step); drawNight();
      });
      if (end.outcome === 'story') {
        told.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(end.audio_base64),c => c.charCodeAt(0))],{type:'audio/mpeg'}));
        swap($('nightTitle'),end.title); swap($('why'),end.why);
        line.hidden = $('nightPlay').hidden = words.hidden = false; reel.classList.add('spun');
        $('nightSeek').max = end.duration_s; button.hidden = true;
        tale2 = end; followNight(); drawNight(); above.sync();
        $('nightPlay').focus({preventScroll:true});
      } else { only(() => true); swap($('nightTitle'),end.outcome === 'question' ? end.question : 'Nothing tonight.'); }
    } catch (error) {
      only(() => true);
      note.textContent = (error.name === 'Refused' && error.message || 'Spool couldn’t be reached.')+' The story above plays without it.'; missed = true;
    }
    label.textContent = missed ? 'Try again' : 'Watch another'; button.removeAttribute('aria-disabled');
    running = false; drawNight();
  }
  $('runNight').onclick = runNight;

  // ---- who helps: the logos move while they are on screen
  const cards = all('.card');
  const live = card => card.toggleAttribute('data-live',!!card.seen && coast.moving());
  const onstage = new IntersectionObserver(seen => { for (const {target,isIntersecting} of seen) { target.seen = isIntersecting; live(target); } });
  for (const card of cards) onstage.observe(card);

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
    const painted = ground === heroStage || ground === dusk || ground === bed;
    const night = ground.dataset.ground === 'night' || ground === dusk && nightAt(mast) || dark() && painted;
    mast.dataset.on = night ? 'night' : ground.dataset.ground;
    // Over the hills the bar needs a ground of its own.
    mast.toggleAttribute('data-solid',painted && ground.getBoundingClientRect().bottom < innerHeight*.66 || ground.dataset.ground === 'night' && !painted);
    mast.toggleAttribute('data-past',heroStage.getBoundingClientRect().bottom < innerHeight*.35);
  }
  let frame;
  function step() {
    frame = 0;
    if (speaking()) { read(); if (hero.at && heroStage.getBoundingClientRect().bottom <= 0) heard = audio.currentTime; }
    else heard = audio.currentTime;
    if (!reduced.matches) clouds.forEach((cloud,i) => { cloud.style.translate = (p*(i ? -16 : 11)).toFixed(2)+'vw 0'; });
    act(); drawYarn(); fall(); bar();
    if (!coast.moving()) drawHero(hero.time);
    if (speaking() || !raw.paused) wake();
  }
  function wake() { frame ||= requestAnimationFrame(step); }
  function relay() { measure(); act(); layScarf(); layDusk(); wake(); }
  addEventListener('scroll',wake,{passive:true});
  addEventListener('resize',relay);
  reduced.addEventListener('change',() => { cards.forEach(live); relay(); });
  $('motion').addEventListener('click',() => { cards.forEach(live); wake(); });
  new MutationObserver(() => {
    hero.night(dark() ? 1 : 0); if (dark()) evening.night(1);
    colors = [0,1,2].map(i => token('--note-'+i)); wake();
  }).observe(root,{attributes:true,attributeFilter:['data-theme']});
  state();
  document.fonts.ready.then(relay);
})();
