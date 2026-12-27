'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const all = (selector,from = document) => Array.from(from.querySelectorAll(selector));
  const {wave, path, rope, ring:loop, fresh, sample, ease, out, long} = window.spoolThread;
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
  const mast = document.querySelector('.mast'), menu = $('menu');
  const showMenu = open => menu.setAttribute('aria-expanded',String(open));
  const menuOpen = () => menu.getAttribute('aria-expanded') === 'true';
  menu.onclick = () => { showMenu(!menuOpen()); if (menuOpen()) $('links').querySelector('a').focus({preventScroll:true}); };
  document.addEventListener('keydown',event => { if (event.key === 'Escape' && menuOpen()) { showMenu(false); menu.focus(); } });
  document.addEventListener('click',event => { if (!menu.contains(event.target)) showMenu(false); });
  document.addEventListener('focusin',event => { if (!event.target.closest('#links,#menu')) showMenu(false); });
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
    const list = document.querySelector('.lines'), begun = on || t > 0 && t < total;
    list.toggleAttribute('data-reading',begun);
    for (const each of lines) {
      if (begun && each === line) each.setAttribute('aria-current','true'); else each.removeAttribute('aria-current');
    }
    seek.value = t;
    seek.setAttribute('aria-valuetext',Math.floor(t)+' of 28 seconds');
    $('time').textContent = begun ? '0:'+String(Math.floor(t)).padStart(2,'0') : '0:28';
  }
  function state() {
    const on = speaking();
    $('hear').classList.toggle('playing',on);
    $('toggle').classList.toggle('playing',on);
    $('hear').querySelector('span').textContent = on ? 'Pause' : 'Hear an example';
    $('toggle').setAttribute('aria-label',(on ? 'Pause' : 'Play')+' Six pictures each');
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
  for (const line of lines) {
    const go = () => { audio.currentTime = Number(line.dataset.at)+.01; start(); };
    line.onclick = go;
    line.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); go(); } };
  }
  const rawButtons = all('.note .round');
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
      button.setAttribute('aria-label',(on ? 'Pause ' : 'Play ')+button.nextElementSibling.textContent);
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

  // ---- how it works
  const how = $('how'), stage = how.querySelector('.stage'), yarn = how.querySelector('.yarn');
  const steps = all('.step',how), articles = all('.note',how), tale = how.querySelector('.story');
  // Wrap words once, so the words kept from each note can travel into the story.
  function split(node) {
    const words = [];
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) { words.push(...split(child)); continue; }
      const parts = child.textContent.split(/(\s+)/).filter(Boolean).map(part => {
        if (!part.trim()) return document.createTextNode(part);
        const word = document.createElement('span');
        word.className = 'word'; word.textContent = part; words.push(word);
        return word;
      });
      child.replaceWith(...parts);
    }
    return words;
  }
  const kept = articles.map(article => split(article.querySelector('mark')));
  const dropped = articles.map(article => [...article.querySelector('p').childNodes].flatMap(child => {
    if (child.nodeType !== 3 || !child.textContent.trim()) return [];
    const span = document.createElement('span');
    child.replaceWith(span); span.append(child);
    return [span];
  }));
  const rolls = articles.map(article => {
    const p = article.querySelector('p'), roll = document.createElement('span');
    roll.className = 'roll'; roll.append(...p.childNodes); p.append(roll);
    return roll;
  });
  const landed = lines.flatMap(line => split(line));
  const from = kept.flat().map((word,i) => ({word, to:landed[i]}));
  let place, film = false, p = 0, sweep = 0;

  function measure() {
    film = !reduced.matches && innerHeight >= 540;
    root.classList.toggle('film',film);
    for (const {word,to} of from) { word.classList.remove('away'); to.classList.remove('splice'); to.style.transform = to.style.opacity = ''; }
    for (const roll of rolls) roll.style.transform = '';
    colors = [0,1,2].map(i => token('--note-'+i));
    const base = stage.getBoundingClientRect();
    const local = node => { const r = node.getBoundingClientRect(); return {x:r.left-base.left, y:r.top-base.top, w:r.width, h:r.height}; };
    place = {notes:articles.map(a => local(a.querySelector('.wave'))), story:local(tale.querySelector('.wave'))};
    from.forEach((item,i) => {
      const to = local(item.to), source = kept.findIndex(words => words.includes(item.word)), note = notes[source];
      const start = local(item.word), k = kept[source].indexOf(item.word)/kept[source].length;
      Object.assign(item,{dx:start.x-to.x, dy:start.y-to.y, scale:start.w/to.w, row:to.y, when:mix(note.at[0],note.at[1],k)/total});
    });
    // A run of words that shares a line in the note and in the story is one cut: it travels in one piece.
    let cut = -1, last;
    for (const item of from) {
      const top = Math.round(item.word.getBoundingClientRect().top);
      if (!last || last.top !== top || Math.abs(last.row-item.row) > 4 || last.dropped !== item.word.closest('.note')) cut++;
      last = {top, row:item.row, dropped:item.word.closest('.note')};
      item.cut = cut;
    }
    for (const item of from) item.at = item.cut/(cut+1);
    // Phone notes show two lines; picking one scrolls it to the part that was kept.
    rolls.forEach((roll,i) => { roll.reach = phone.matches && film ? Math.min(roll.offsetHeight-roll.parentNode.clientHeight,kept[i][0].offsetTop-roll.offsetTop) : 0; });
  }
  const show = (node,amount,shift = 0) => { node.style.opacity = amount; node.style.transform = shift ? 'translateY('+shift.toFixed(1)+'px)' : ''; node.style.visibility = amount < .01 ? 'hidden' : ''; };
  const PICK = [.17,.36], WAVES = [.43,.6], JOIN = [.48,.8];

  function act() {
    if (!film) {
      for (const node of [...steps,...articles,tale.querySelector('header'),tale.querySelector('.byline'),...dropped.flat()]) node.style.cssText = '';
      return;
    }
    const box = how.getBoundingClientRect();
    p = clamp(-box.top/(box.height-innerHeight));
    // One heading leaves before the next arrives.
    const leave = at => ease((p-at)/.03), come = at => out((p-at-.028)/.04), a = come(.12), b = come(.47);
    show(steps[0],1-leave(.12),-22*leave(.12)); show(steps[1],Math.min(a,1-leave(.47)),26*(1-a)-22*leave(.47)); show(steps[2],b,26*(1-b));
    const chosen = ease((p-PICK[0])/(PICK[1]-PICK[0])), gone = ease((p-WAVES[0]+.02)/.07);
    dropped.flat().forEach((span,i,list) => { span.style.opacity = mix(1,.2,ease(chosen*1.8-i/list.length*.8))*(1-gone); });
    articles.forEach((article,i) => {
      const head = article.querySelector('header');
      head.style.opacity = 1-gone; head.style.visibility = gone > .98 ? 'hidden' : '';
      article.querySelector('p').style.color = 'color-mix(in srgb,'+colors[i]+' '+Math.round(74*chosen)+'%,var(--ink))';
      article.querySelector('p').style.opacity = phone.matches ? 1-gone : '';
      article.inert = gone > .5;
    });
    const begin = phone.matches ? .57 : JOIN[0], t = (p-begin)/(JOIN[1]-begin);
    rolls.forEach(roll => { roll.style.transform = roll.reach ? 'translateY('+(-roll.reach*ease(chosen*1.4-.2)).toFixed(1)+'px)' : ''; });
    sweep = phone.matches && t > 0 && t < 1 ? t : 0;
    for (const {word,to,dx,dy,scale,at,when} of from) {
      if (phone.matches) {               // a playhead crosses the joined sound and each word arrives as it is reached
        const e = out((t-when*.94)/.06);
        word.classList.toggle('away',gone > .98);
        to.style.opacity = e; to.style.transform = e < 1 ? 'translateY('+(9*(1-e)).toFixed(1)+'px)' : '';
        continue;
      }
      const e = clamp((t-at*.62)/.38), moving = e > 0, air = moving && e < 1;
      word.classList.toggle('away',moving);
      to.classList.toggle('splice',air);
      if (!moving) { to.style.opacity = 0; continue; }
      // Lifts first, slides across, then settles: the sideways move leads and the drop follows.
      const go = ease(e*1.15), x = 1-go, y = 1-ease(e*1.3-.3), lift = Math.sin(Math.PI*e)*-16;
      to.style.opacity = 1;
      to.style.transform = air ? 'translate('+(dx*x).toFixed(1)+'px,'+(dy*y+lift).toFixed(1)+'px) scale('+mix(scale,1,go).toFixed(3)+')' : '';
    }
    const done = ease((p-JOIN[1]+.06)/.07);
    show(tale.querySelector('header'),done,10*(1-done)); show(tale.querySelector('.byline'),done);
    tale.inert = done < .5;
    tale.style.pointerEvents = done < .5 ? 'none' : '';
  }

  function drawYarn(t) {
    if (!place) return;
    const ctx = fresh(yarn), small = phone.matches, line = small ? 2.6 : 3.4, pitch = small ? 4.4 : 6;
    const enter = film ? clamp(1.15-how.getBoundingClientRect().top/innerHeight) : 1;
    const chosen = film ? ease((p-PICK[0])/(PICK[1]-PICK[0])) : 1, q = film ? ease((p-WAVES[0])/(WAVES[1]-WAVES[0])) : 0;
    const settled = !film || q >= 1;
    notes.forEach((note,i) => {
      const box = place.notes[i], [a,b] = note.keep.map(n => n/note.length), color = colors[i];
      const drawn = film ? ease(enter*1.7-i*.28) : 1;
      if (drawn <= 0) return;
      const heardRaw = rawNote === i && !raw.paused || raw.currentTime > 0 && rawNote === i ? raw.currentTime/note.length : 1;
      const lay = (f,g,swell,alpha) => {
        g = Math.min(g,drawn);
        if (g > f) wave(ctx,note.levels,{x:box.x+box.w*f, y:box.y+box.h/2, w:box.w*(g-f), h:box.h, from:f, to:g, color, line, pitch, swell,
          alpha:s => alpha*(heardRaw < 1 && mix(f,g,s) > heardRaw ? .4 : 1)});
      };
      if (q < 1 || !film) {
        const rest = film ? mix(1,.12,chosen) : .5, fade = film ? mix(1,.3,chosen)*(1-ease(q*5)) : .45;
        if (fade > .01) { lay(0,a,rest,fade); lay(b,1,rest,fade); }
      }
      if (!film) return lay(a,b,1,1);
      if (settled) return;
      // The kept length lifts out of its note and lands in its own place in the story.
      const e = ease(q*1.25-i*.11), end = place.story;
      const x = mix(box.x+box.w*a,end.x+end.w*note.at[0]/total,e), w = mix(box.w*(b-a),end.w*(note.at[1]-note.at[0])/total,e);
      const y = mix(box.y+box.h/2,end.y+end.h/2,e)-Math.sin(Math.PI*e)*(small ? 14 : 34)*(i-1), h = mix(box.h,end.h,e);
      const cut = Math.min(1,(drawn-a)/(b-a));
      if (cut > 0) wave(ctx,note.levels,{x, y, w:w*cut, h, from:a, to:mix(a,b,cut), color, line:mix(line,line*1.15,e), pitch});
    });
    if (settled) {
      const box = place.story, at = sweep || heard/total, begun = at > 0 && at < 1;
      wave(ctx,story,{x:box.x, y:box.y+box.h/2, w:box.w, h:box.h, line:line*1.15, pitch, color:s => colors[sourceAt(s*total)] ?? colors[2],
        alpha:s => begun && s > at ? .36 : 1, swell:1});
      if (begun) { ctx.fillStyle = token('--ink'); ctx.beginPath(); ctx.roundRect(box.x+box.w*at-1.5,box.y-2,3,box.h+4,1.5); ctx.fill(); }
    }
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
    act(); drawYarn(performance.now()/1000); drawLine(); fall(); bar();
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
