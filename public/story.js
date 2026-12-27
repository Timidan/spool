'use strict';
// Stories: ordering the recordings, the wait, and a player that shows which recording every part came from.
window.spoolStory = app => {
  const {$, node, icon, clock, device, reduced, waves} = app;
  const {wave, fresh, ease, out} = window.spoolThread, {create, joined, readable} = window.spoolWords;
  const endpoint = '/api/demo/story', notice = 'claude-30d-v2', correcting = 'story-corrections-v1';
  const form = $('compose'), loom = $('loom'), canvas = loom.querySelector('canvas'), strands = $('strands'), tell = $('tell'), seek = $('seek');
  const mix = (a,b,t) => a+(b-a)*t, clamp = (n,a = 0,b = 1) => Math.min(b,Math.max(a,n)), now = () => performance.now();
  const lively = () => !reduced.matches && app.moving();

  // ---- the threads in the sky. Each recording is one thread; a story is the kept lengths of them, joined.
  // cuts: {row, a, b} in seconds of the recording (when its place is known), {u, v} in seconds of the story.
  let rows = [], cuts = [], length = 0, state = 'idle', since = 0, frame, hover, time = null, original = null, joins = [];
  const deep = {'#4475ed':'#2454d6','#c98200':'#a56700','#009885':'#006e60','#9661d8':'#7139bd','#b8439f':'#9a2783'};
  const tone = color => document.documentElement.dataset.theme === 'dark' ? app.shade(color) : deep[color] || color;
  const levelsOf = id => waves.get(id) || [0,0];
  function rowFor(source) {
    const el = node('li'), name = node('b',source.name), gone = !source.item;
    el.append(name,node('span',gone ? 'deleted' : clock(Math.max(1,Math.round(source.duration)))));
    el.style.setProperty('--entry-color',tone(source.color));
    if (source.item) app.watch(source.item.id,paint);
    return {...source, el, sent:1};
  }
  function hang(sources) {
    const old = new Map(rows.map(row => [row.id,row]));
    rows = sources.map(source => Object.assign(old.get(source.id) || rowFor(source),{color:source.color}));
    strands.replaceChildren(...rows.map(row => row.el));
    cuts = []; joins = []; length = 0; time = original = null;
    state = 'hanging'; since = now();
    tell.disabled = !rows.length;
    paint();
  }
  function shape() {
    const W = canvas.clientWidth, H = canvas.clientHeight, n = rows.length || 1, label = H < 200 ? 15 : 19;
    const woven = state !== 'woven' ? 0 : !rows.length ? 1 : lively() ? ease((now()-since-100)/850) : 1;
    const S = seek.offsetHeight || 60, region = H-S-Math.max(H < 300 ? 14 : 26,tell.offsetHeight/2+18-S/2), pitch = Math.min(H/Math.max(2,n),104), tight = Math.min(region/n,96);
    const longest = Math.max(1,...rows.map(row => row.duration));
    // The round button stands beside the recordings while they are chosen, and beside the story once there is one.
    const R = tell.offsetLeft-canvas.offsetLeft-parseFloat(getComputedStyle(tell).marginLeft), wide = mix(R,W-6,woven);
    return {W, H, S, Y:H-S/2, woven, label, wide, x:s => 3+(R-6)*s/length, from:s => clamp((s-3)/(R-6))*length, at:i => {
      const h = mix(Math.min(pitch-label-10,58),Math.max(12,Math.min(tight-label-8,48)),woven);
      return {h, y:mix((H-pitch*n)/2+pitch*i,(region-tight*n)/2+tight*i,woven)+label+h/2+2, w:wide*Math.max(.2,rows[i].duration/longest)};
    }};
  }
  // When a story arrives its pieces leave one after another, all within 0.6 s however many there are.
  const gap = () => Math.min(.15,.6/cuts.length);
  function paint() { frame ??= requestAnimationFrame(draw); }
  function draw() {
    frame = null;
    if (loom.hidden || !canvas.clientWidth) return;
    const pen = fresh(canvas), {W,S,Y,woven,label,wide,x,at} = shape(), t = now()/1000, wait = state === 'waiting', gone = (now()-since)/1000;
    const line = W < 420 ? 2.6 : 3.3, pitch = W < 420 ? 5 : 6.4, motion = lively();
    let more = wait && motion;
    if (time != null) time = app.time() ?? time;
    const playing = cuts.find(cut => time != null && time >= cut.u && time < cut.v), lit = original ? null : playing || hover;
    const dim = state === 'woven' ? motion ? ease(gone/.7) : 1 : 0;
    rows.forEach((row,i) => {
      const goal = at(i);
      // Rows ease to their place, so a new order is seen as threads changing places.
      if (row.y == null || !motion || woven && woven < 1) row.y = goal.y;
      else if (Math.abs(goal.y-row.y) > .3) { row.y += (goal.y-row.y)*.2; more = true; } else row.y = goal.y;
      row.h = goal.h; row.w = goal.w;
      const color = tone(row.color), levels = levelsOf(row.id), box = {x:3, y:row.y, w:row.w, h:row.h, color, line, pitch};
      const drawn = motion && row.born ? out((now()-row.born)/700) : 1;
      if (drawn < 1) more = true;
      row.el.style.maxWidth = wide+'px';
      row.el.style.transform = `translateY(${(row.y-row.h/2-label-1).toFixed(1)}px)`;
      row.el.classList.toggle('lit',lit?.row === row || original?.row === row);
      if (row.flying) { row.flying.style.top = canvas.getBoundingClientRect().top+row.y-row.flying.offsetHeight/2+'px'; return; }
      if (!row.item) return wave(pen,[0,0],{...box, alpha:.35});
      if (state !== 'woven') return wave(pen,levels,{...box, w:row.w*drawn, to:drawn,
        swell:wait && motion ? s => .66+.34*Math.sin(s*6-t*2.2-i*1.3) : 1, alpha:s => s <= row.sent ? 1 : .38});
      // The parts that were left out step back; the kept ones stay in full colour.
      const kept = cuts.filter(cut => cut.row === row && cut.a != null).sort((p,q) => p.a-q.a), known = cuts.some(cut => cut.row === row && cut.a != null);
      let from = 0;
      const part = (a,b,rest) => { if (b-a > .004) wave(pen,levels,{...box, x:3+row.w*a, w:row.w*(b-a), from:a, to:b, swell:rest ? mix(1,.3,dim) : 1, alpha:rest ? mix(1,.34,dim) : 1}); };
      for (const cut of kept) { const a = cut.a/row.duration, b = cut.b/row.duration; part(from,a,true); part(Math.max(from,a),b,false); from = Math.max(from,b); }
      part(from,1,known || original?.row !== row);
    });
    if (state === 'woven') {
      // Fine threads run from the part being heard down to its place in the story. The strongest one is this moment.
      const link = woven >= 1 && lit?.a != null && lit.row.item ? lit : null, last = joins.at(-1);
      if (last?.cut !== link && !(last?.end && !link)) { if (last) last.end ??= now(); if (link) joins.push({cut:link, start:now()}); }
      joins = joins.filter(join => !join.end || motion && now()-join.end < 260);
      for (const {cut,start,end} of joins) {
        const {row} = cut, a = 3+row.w*cut.a/row.duration, b = 3+row.w*cut.b/row.duration, c = x(cut.u)+2, d = x(cut.v)-2, y = row.y+row.h/2+4, z = Y-S/2-4;
        const grown = motion ? out((now()-start)/420) : 1, left = end ? 1-(now()-end)/260 : 1, count = Math.round(clamp(Math.min(b-a,d-c)/6,3,30));
        if (grown < 1 || end) more = true;
        pen.strokeStyle = tone(row.color); pen.lineCap = 'round';
        const strand = (s,width,alpha) => {
          const p = mix(a,b,s), q = mix(c,d,s), long = Math.hypot(q-p,z-y)*1.12;
          pen.setLineDash(grown < 1 ? [long*grown,long*2] : []); pen.lineWidth = width; pen.globalAlpha = alpha*left;
          pen.beginPath(); pen.moveTo(p,y); pen.bezierCurveTo(p,mix(y,z,.55),q,mix(y,z,.45),q,z); pen.stroke();
        };
        for (let i = 0; i <= count; i++) strand(i/count,1,.4);
        if (cut === playing && !end) strand(clamp((time-cut.u)/(cut.v-cut.u)),2.6,1);
      }
      pen.setLineDash([]); pen.globalAlpha = 1;
      cuts.forEach((cut,i) => {
        const e = motion && cut.row?.item ? ease((gone-.35-i*gap())/.75) : 1;
        if (e < 1) more = true;
        if (e <= 0) return;
        const {row} = cut, whole = levelsOf(app.story()?.id), placed = cut.a != null && row?.item;
        const from = placed ? cut.a/row.duration : cut.u/length, to = placed ? cut.b/row.duration : cut.v/length;
        const X = x(cut.u)+2, w = Math.max(6,x(cut.v)-x(cut.u)-4), a = placed ? 3+row.w*from : X;
        wave(pen,placed ? levelsOf(row.id) : whole,{x:mix(a,X,e), w:mix(placed ? Math.max(6,row.w*(to-from)) : w,w,e), y:row && e < 1 ? mix(row.y,Y,e) : Y, h:mix(row?.h || S,S,e), from, to,
          color:tone(cut.color), line, pitch, alpha:original ? .4 : 1});
      });
      const ink = getComputedStyle(canvas).color, head = (at,y,h) => { pen.fillStyle = ink; pen.beginPath(); pen.roundRect(at-1.25,y-h/2-3,2.5,h+6,1.25); pen.fill(); };
      if (original) head(3+original.row.w*clamp((app.time() ?? 0)/original.row.duration),original.row.y,original.row.h);
      else if (time != null) {
        head(x(clamp(time,0,length)),Y,S);
        if (playing?.a != null && playing.row.item) head(3+playing.row.w*(playing.a+(time-playing.u))/playing.row.duration,playing.row.y,playing.row.h);
      }
    } else if (original) head2(pen,original);
    if (app.sounding()) app.push(level());
    if (more || woven > 0 && woven < 1 || app.sounding()) paint();
  }
  function head2(pen,{row}) {
    pen.fillStyle = getComputedStyle(canvas).color;
    pen.beginPath(); pen.roundRect(3+row.w*clamp((app.time() ?? 0)/row.duration)-1.25,row.y-row.h/2-3,2.5,row.h+6,1.25); pen.fill();
  }
  // How loud the sound is right now, so it travels along the thread to the round button.
  function level() {
    const item = original?.row.item || app.story(), levels = levelsOf(item?.id);
    return levels[Math.floor(clamp((app.time() ?? 0)/(item?.duration || 1))*(levels.length-1))] || 0;
  }
  addEventListener('resize',() => { for (const row of rows) row.y = null; paint(); });
  new MutationObserver(() => { for (const row of rows) row.el.style.setProperty('--entry-color',tone(row.color)); paint(); })
    .observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  // Pointing at a thread: the story seeks, a recording plays from that moment.
  function under(event) {
    const box = canvas.getBoundingClientRect(), px = event.clientX-box.left, py = event.clientY-box.top, {S,Y,x,from} = shape();
    if (state !== 'woven') return {};
    if (Math.abs(py-Y) < S/2+8) { const s = from(px); return px < x(length)+10 ? {s, cut:cuts.find(cut => s >= cut.u && s < cut.v)} : {}; }
    const row = rows.find(row => row.item && Math.abs(py-row.y) < row.h/2+10 && px < row.w+12);
    if (!row) return {};
    const at = clamp((px-3)/row.w)*row.duration;
    return {row, at, cut:cuts.find(cut => cut.row === row && cut.a != null && at >= cut.a && at < cut.b)};
  }
  loom.addEventListener('pointermove',event => { const {cut,row} = under(event); if (cut !== hover) { hover = cut; paint(); } canvas.style.cursor = cut || row ? 'pointer' : ''; });
  loom.addEventListener('pointerleave',() => { hover = null; paint(); });
  canvas.addEventListener('click',event => {
    const {cut,row,at} = under(event);
    if (row && cut) app.play(app.story(),deck,cut.u+at-cut.a);
    else if (row) hear(row,at);
  });

  // ---- playing. The same round button plays the story, or the chosen recordings in their order.
  function face(playing) {
    tell.replaceChildren($('waited') || waited,icon(playing ? 'pause' : 'play'));
    tell.setAttribute('aria-label',playing ? 'Pause' : app.view() === 'story' ? 'Play story' : 'Play these recordings in order');
    tell.title = tell.getAttribute('aria-label');
  }
  const waited = $('waited');
  const deck = {
    append:el => loom.append(el),
    setPlaying(on) { if (on) { time ??= 0; original = null; } face(on); paint(); },
    updatePlayer(t) {
      time = t; seek.value = t;
      seek.setAttribute('aria-valuetext',clock(t)+' of '+clock(length));
      $('at').textContent = clock(t);
      const said = words?.at(t);
      if (said && said !== here) { here = said; follow(said); }
    },
    resetPlayer() { time = here = null; seek.value = 0; $('at').textContent = clock(0); words?.at(null); face(false); paint(); }
  };
  let words, here, touched = 0;
  // The page follows the voice, unless the reader has just scrolled somewhere else.
  $('library').addEventListener('wheel',() => { touched = now(); },{passive:true});
  $('library').addEventListener('touchmove',() => { touched = now(); },{passive:true});
  function follow(el) {
    const box = $('library'), at = el.getBoundingClientRect(), page = box.getBoundingClientRect();
    if (now()-touched < 5000 || words.editing() || at.top > page.top+70 && at.bottom < page.bottom-90) return;
    box.scrollTo({top:box.scrollTop+at.top-page.top-page.height*.3, behavior:lively() ? 'smooth' : 'instant'});
  }
  // An original, heard in its own thread. In the composer they follow one another.
  function hear(row,at = 0,next) {
    const button = () => document.querySelector(`.original[data-id="${row.id}"]`);
    app.play(row.item,{append:el => loom.append(el),
      setPlaying(on) { if (on) { original = {row}; time = null; words?.at(null); } if (next) face(on); button()?.classList.toggle('on',on); if (button()) button().lastElementChild.textContent = on ? 'Pause original' : 'Play original'; paint(); },
      updatePlayer() { paint(); },
      resetPlayer() { this.setPlaying(false); original = null; paint(); },
      ended:next},at);
  }
  function run(i = 0) { const row = rows[i]; if (row) hear(row,0,() => app.view() !== 'story' && run(i+1)); }
  tell.onclick = () => {
    if (app.view() === 'story') app.play(app.story(),deck);
    else if (original) app.play(original.row.item);
    else run();
  };
  seek.oninput = () => { time = seek.valueAsNumber; $('at').textContent = clock(time); paint(); };
  seek.onchange = () => app.play(app.story(),deck,seek.valueAsNumber);

  // ---- choosing. Ticking a recording lifts its thread out of the journal into the sky.
  const source = item => ({id:item.id, item, name:app.titleOf(item), duration:item.duration, color:app.colorOf(item)});
  let chosen = [];
  function pick(items,from) {
    const added = items.find(item => !rows.some(row => row.id === item.id));
    chosen = items;
    hang(items.map(source));
    const row = added && rows.find(row => row.id === added.id);
    if (!row) return;
    row.born = now();
    if (!from || !lively() || !waves.has(row.id)) return;
    draw();
    const box = canvas.getBoundingClientRect(), a = from.getBoundingClientRect(), h = Math.max(24,row.h), fly = node('canvas','','fly');
    if (!row.w || a.width < 20) return;
    Object.assign(fly.style,{left:box.left+'px', top:box.top+row.y-h/2+'px', width:row.w+6+'px', height:h+'px'});
    document.body.append(fly);
    wave(fresh(fly),levelsOf(row.id),{x:3, y:h/2, w:row.w, h:h-6, color:tone(row.color), line:3, pitch:6});
    row.born = 0; row.flying = fly; const done = () => { fly.remove(); row.flying = null; paint(); };
    fly.animate([{transform:`translate(${a.left-box.left}px,${a.top+a.height/2-box.top-row.y}px) scale(${a.width/(row.w+6)},${a.height/h})`},{transform:'none'}],
      {duration:480, easing:'cubic-bezier(.4,.05,.15,1)'}).finished.then(done,done);
  }

  // ---- shaping
  let ready = false, sending = false, request, countdown, shareable = [], stuck = [];
  const total = () => chosen.reduce((sum,item) => sum+item.duration,0);
  // A correction replaces the words of the whole recording, so one with missing words can't be sent.
  function whole(item) {
    const text = item.transcript?.trim() || '';
    return text.length > 0 && text.length <= 3000 && !item.segments?.some(part => part.gap) && (item.heard == null || item.heard > item.duration-.8);
  }
  function row(item,i) {
    const li = node('li'), name = app.titleOf(item), select = node('select'), words = joined(item.segments || []) || item.transcript;
    for (const [code,label] of Object.entries(app.languages)) select.add(new Option(label,code));
    select.name = 'language'+i;
    select.value = item.language in app.languages ? item.language : 'auto';
    select.setAttribute('aria-label','Language of '+name);
    li.dataset.id = item.id;
    li.style.setProperty('--entry-color',app.colorOf(item));
    const who = node('div','','who');
    who.append(node('b',name),node('span',app.date(item.created)),select);
    li.append(who);
    if (words) li.append(node('p',words,'gist'));
    const tools = node('div','','order');
    const step = (label,glyph,by) => {
      const b = app.action(label+' '+name,glyph,glyph,() => shift(i,by));
      b.disabled = i+by < 0 || i+by >= chosen.length;
      return b;
    };
    if (chosen.length > 1) tools.append(step('Move earlier:','up',-1),step('Move later:','lower',1));
    tools.append(app.action('Take out '+name,'close','out',() => drop(i)));
    li.append(tools);
    return li;
  }
  function list() {
    const box = $('chosen'), before = new Map([...box.children].map(li => [li.dataset.id,li.getBoundingClientRect().top]));
    box.replaceChildren(...chosen.map(row));
    if (lively()) for (const li of box.children) {
      const delta = (before.get(li.dataset.id) ?? li.getBoundingClientRect().top)-li.getBoundingClientRect().top;
      if (delta) li.animate([{transform:`translateY(${delta}px)`},{transform:'none'}],{duration:320, easing:'cubic-bezier(.3,.1,.15,1)'});
    }
    $('addMore').hidden = chosen.length >= 3;
    $('everyRow').hidden = chosen.length < 2;
    $('total').textContent = clock(Math.round(total()));
    const fixed = chosen.filter(item => item.edited);
    shareable = fixed.filter(whole); stuck = fixed.filter(item => !whole(item) && item.transcript);
    const names = items => new Intl.ListFormat('en').format(items.map(item => '“'+app.titleOf(item)+'”'));
    $('corrections').hidden = !shareable.length;
    if (shareable.length) {
      $('shareText').textContent = 'Also send my corrected words for '+names(shareable)+'. Claude reads them instead of Deepgram’s. The sound stays the same.';
      $('sharing').replaceChildren(...shareable.flatMap(item => [node('dt',app.titleOf(item)),node('dd',item.transcript)]));
    }
    $('kept').hidden = !stuck.length;
    if (stuck.length) $('kept').textContent = 'Your corrected words for '+names(stuck)+' stay on this device. '+(stuck.some(item => item.transcript.length > 3000) ? 'They are too long to send.' : 'Captions missed part of the recording, so they can’t be sent.');
    outcome();
  }
  function shift(i,by) {
    app.silence();
    [chosen[i],chosen[i+by]] = [chosen[i+by],chosen[i]];
    app.reorder(chosen.map(item => item.id));
    withdraw(); list(); hang(chosen.map(source));
    const li = $('chosen').children[i+by], again = li.querySelector(by < 0 ? '.up' : '.lower');
    (again.disabled ? li.querySelector(by < 0 ? '.lower' : '.up') : again).focus();
  }
  function drop(i) {
    app.silence();
    const [item] = chosen.splice(i,1);
    app.unpick(item.id);
    if (!chosen.length) return app.back();
    withdraw(); list(); hang(chosen.map(source));
    $('chosen').children[Math.min(i,chosen.length-1)].querySelector('.out').focus();
  }
  function outcome() {
    const {detail,lengthTarget} = form.elements;
    $('outcome').textContent = [{concise:'A short excerpt that ends on your latest words.', balanced:'The main thread, with the context and one example it needs.',
      detailed:'The setup, the turns and the examples along the way.'}[detail.value],
      chosen.length < 2 ? '' : $('every').checked ? 'Something from every recording.' : 'Only the recordings that fit.',
      {0:'As long as it needs to be.', 30:'30 seconds at most.', 60:'1 minute at most.'}[lengthTarget.value]].filter(Boolean).join(' ');
  }
  function progress(text,error = false) { app.status(text,error,$('progress')); }
  function actions() {
    const open = ready && !sending && !countdown && navigator.onLine;
    $('agree').disabled = $('share').disabled = $('send').disabled = $('without').disabled = !open;
  }
  // Permission is for exactly this choice, order, settings and wording.
  function withdraw() {
    $('agree').checked = $('share').checked = false;
    $('without').hidden = true;
    actions();
  }
  form.onchange = event => {
    const spoken = event.target.closest('#chosen li');
    if (spoken) {
      const item = chosen.find(item => item.id === spoken.dataset.id);
      item.language = event.target.value;
      device.update(item.id,{language:item.language}).catch(() => {});
    }
    if (event.target !== $('agree') && event.target !== $('share')) { withdraw(); outcome(); }
    else if (ready) progress('');
    actions();
  };
  for (const change of ['online','offline']) addEventListener(change,() => { if (app.view() === 'compose' && !sending) check(); });

  // Asking whether stories are available is free, so it can be repeated. Only sending recordings costs something.
  const offerCheck = on => { $('recheck').hidden = !on; $('send').hidden = on; };
  $('recheck').onclick = () => { $('progress').focus(); check(); };
  let asked = 0;
  async function check() {
    const turn = ++asked, signal = AbortSignal.timeout(10000);
    ready = false; withdraw(); offerCheck(false);
    if (!navigator.onLine) return progress('You’re offline. Your recordings, order and settings stay here, and nothing is sent.');
    progress('Checking whether stories are available…');
    try {
      // Browsers say they are online a moment before they are, so a failed question is asked once more.
      const ask = () => fetch(endpoint,{credentials:'same-origin', cache:'no-store', redirect:'error', signal});
      const response = await ask().catch(() => new Promise(done => setTimeout(done,1500)).then(ask));
      if (!response.ok) throw new Error();
      const {available, details, notice:version, correction_notice} = await response.json();
      if (turn !== asked) return;
      if (!available) { offerCheck(true); return progress('Creating stories is paused. Your recordings stay on this device, and you can still play and export them.'); }
      if (version !== notice || correction_notice !== correcting) return progress('The processing notice has changed. Close and reopen Spool to read it before you create a story.',true);
      if (!Object.keys(details || {}).length) throw new Error();
      app.list($('disclosures'),details);
      ready = true;
      progress('');
    } catch { if (turn !== asked) return; offerCheck(true); progress('Spool couldn’t be reached. Your recordings stay on this device.',true); }
    finally { actions(); }
  }
  // A new story starts from the plain settings. Going back to add a recording keeps the ones that were chosen.
  function begin() { form.reset(); $('chosen').replaceChildren(); }
  function compose(items) {
    chosen = items;
    sending = false; clearInterval(countdown); countdown = null;
    list(); hang(chosen.map(source)); face(false);
    form.querySelectorAll('details').forEach(el => { el.open = false; });
    app.status('');   // a note about the journal would lie over the button here
    app.show('compose',$('composeTitle'));
    check();
  }
  $('addMore').onclick = () => app.back();

  // ---- the wait. Sending is measured by the browser. After that only the time is known, so only the time is shown.
  function post(data,headers,onsent) {
    return new Promise((resolve,reject) => {
      const xhr = request = new XMLHttpRequest();
      xhr.open('POST',endpoint);
      xhr.responseType = 'json';
      for (const [name,value] of Object.entries(headers)) xhr.setRequestHeader(name,value);
      xhr.upload.onprogress = event => event.lengthComputable && onsent(event.loaded/event.total);
      xhr.upload.onload = () => onsent(1);
      xhr.onload = () => resolve({status:xhr.status, body:xhr.response, retry:Number(xhr.getResponseHeader('Retry-After'))});
      xhr.onerror = xhr.onabort = xhr.ontimeout = () => reject(new Error());
      xhr.timeout = 150000;
      xhr.send(data);
    });
  }
  let ticking, began;
  function making() {
    state = 'waiting'; since = began = now();
    for (const row of rows) row.sent = 0;
    app.show('making',$('makingTitle'));
    $('makingNote').textContent = 'Sending '+(rows.length === 1 ? 'your recording' : 'your '+rows.length+' recordings')+'. Keep Spool open.';
    const last = app.items().find(item => item.made?.took_s);
    $('lastTime').textContent = last ? 'Your last story took '+clock(last.made.took_s)+'.' : '';
    // Something to read in the meantime: what these recordings say.
    $('waiting').replaceChildren(...chosen.filter(item => item.transcript).flatMap(item => {
      const name = node('h2',app.titleOf(item));
      name.style.setProperty('--part',app.colorOf(item));
      return [name,node('p',item.transcript,'words')];
    }));
    waited.hidden = false; tell.disabled = true; tell.setAttribute('aria-label','Creating your story');
    const tick = () => { waited.textContent = clock((now()-began)/1000); };
    tick(); ticking = setInterval(tick,250);
    paint();
  }
  function rest() {
    clearInterval(ticking);
    waited.hidden = true; tell.disabled = false;
    request = null; sending = false;
    if ($('stopDialog').open) $('stopDialog').close();
  }
  const trouble = {
    'Record clear speech in each clip.':'Spool couldn’t hear clear speech in one of these recordings. Take it out, or record it again.',
    'Keep each spoken passage in the corrected transcript.':'One of your corrections leaves out something that was said. Create the story without your corrections, or put those words back.',
    'The edit left out a required recording.':'No part of one recording fitted. Turn off “Include every recording”, or choose more detail.',
    'Use 1–3,000 characters per correction.':'One of your corrections is empty or longer than 3,000 characters. Create the story without your corrections, or change it.'
  };
  function problem({status,body,retry}) {
    const said = typeof body?.detail === 'string' ? body.detail : '';
    if (status === 422 || status === 413) return trouble[said] || said || 'Spool couldn’t make a story from these recordings.';
    if (status === 429) { hold(clamp(retry || 5,1,60)); return ''; }
    if (status === 403) return 'Stories can only be created from Spool’s own address. Open Spool there and try again.';
    if (status === 400) return trouble[said] || (/^Confirm/.test(said) ? 'Spool needs your permission again. Read the notice, tick the box and try once more.' : said) || 'Spool couldn’t read this request. Check your choices and try again.';
    if (status === 503) return 'Spool can’t make stories right now. Your recordings, order and settings are still here.';
    return 'Spool couldn’t make this story. Your recordings, order and settings are still here.';
  }
  // Busy: wait as long as the server asks. Sending again stays a person's decision.
  function hold(seconds) {
    let left = seconds;
    const say = () => progress(left ? 'Spool is busy with other stories. You can try again in '+left+' s.' : 'You can try again now. Your recordings, order and settings are still here.');
    clearInterval(countdown);
    countdown = setInterval(() => { left--; if (!left) { clearInterval(countdown); countdown = null; } say(); actions(); },1000);
    say();
  }
  form.onsubmit = event => { event.preventDefault(); submit(); };
  $('without').onclick = () => { $('share').checked = false; submit(); };
  async function submit() {
    if (app.view() !== 'compose' || !ready || sending || countdown || !navigator.onLine) return;
    if (!$('agree').checked) {
      progress('Tick the box first, so Spool may send these recordings.');
      $('agree').focus({preventScroll:true});
      return $('agree').scrollIntoView({block:'center', behavior:lively() ? 'smooth' : 'instant'});
    }
    const share = $('share').checked && !$('corrections').hidden, target = Number(form.elements.lengthTarget.value), items = [...chosen];
    const data = new FormData();
    data.set('permission','yes');
    data.set('detail',form.elements.detail.value);
    data.set('target_s',String(target));
    data.set('include_all',$('every').checked ? 'yes' : 'no');
    data.set('consent',notice);
    if (share) data.set('text_consent',correcting);
    items.forEach((item,i) => {
      item.language = form.elements['language'+i].value;
      data.set('language'+i,item.language);
      if (share && shareable.includes(item)) data.set('text'+i,item.transcript.trim());
    });
    sending = true;
    app.silence();
    withdraw(); progress('');
    making();
    let reply;
    try {
      const sizes = [];
      for (const [i,item] of items.entries()) {
        const audio = await device.read(item.id);
        sizes.push(audio.size);
        data.set('file'+i,audio,'memo');
      }
      if (!sending) return;
      const all = sizes.reduce((a,b) => a+b,0);
      reply = await post(data,{'X-Spool-Consent':notice},part => {
        // The files leave in this order, so each thread fills as its own sound goes.
        let left = part*all;
        rows.forEach((row,i) => { row.sent = clamp(left/sizes[i]); left -= sizes[i]; });
        if (part >= 1) $('makingNote').textContent = 'Sent. Your story is being made. Keep Spool open.';
        paint();
      });
    } catch {
      if (!sending) return;
      rest();
      return fail(navigator.onLine ? 'The connection was lost before the story came back. It isn’t sent again unless you choose to.' : 'You’re offline. Your recordings, order and settings are still here.');
    }
    if (!sending) return;
    const result = reply.body;
    if (reply.status !== 200) {
      rest(); fail(problem(reply));
      $('without').hidden = !/correct/.test(result?.detail);
      if (reply.status === 400) again();
      return;
    }
    if (!result?.audio_base64 || !(result.duration_s > 0) || !Array.isArray(result.cut_map) || !result.cut_map.length || result.target_s !== target) { rest(); return fail('The story came back incomplete. Your recordings, order and settings are still here.'); }
    land(result,items,Math.round((now()-began)/1000));
  }
  function fail(text) {
    state = 'hanging'; for (const row of rows) row.sent = 1;
    app.show('compose',$('progress'));
    face(false); withdraw();
    if (text) progress(text,true);
    paint();
    $('progress').scrollIntoView({block:'center'});
  }
  // A refused notice is read again before anything else can be agreed to.
  async function again() {
    const said = $('progress').textContent, offer = $('without').hidden;
    await check();
    if (ready) { progress(said,true); $('without').hidden = offer; }
  }
  function stop() {
    if (!sending) return;
    $('stopDialog').returnValue = '';
    $('stopDialog').showModal();
  }
  $('stopDialog').onclose = () => {
    if ($('stopDialog').returnValue !== 'stop' || !sending) return;
    const live = request;
    rest(); live?.abort();
    fail(''); progress('Stopped. Your recordings, order and settings are still here.');
  };
  $('stopMaking').onclick = stop;

  // ---- the story arrives. It is saved before anything moves.
  async function land(result,items,took_s) {
    let bytes;
    try { bytes = Uint8Array.from(atob(result.audio_base64),c => c.charCodeAt(0)); }
    catch { rest(); return fail('The story came back incomplete. Your recordings, order and settings are still here.'); }
    const mp3 = new Blob([bytes],{type:'audio/mpeg'}), texts = result.source_transcripts || [];
    const parts = result.cut_map.map((part,cut) => ({start_s:part.start_s, end_s:part.end_s, text:readable(part.text || ''), cut, source:items[part.source] ? part.source : 0,
      color:app.colorOf(items[part.source] || items[0])}));
    const made = {took_s, sources:items.map(item => ({id:item.id, name:app.titleOf(item), duration:item.duration, color:app.colorOf(item), created:item.created}))};
    let saved;
    try {
      saved = await device.saveStory(mp3,{name:'Story · '+app.date(Date.now()), duration:result.duration_s, transcript:parts.map(part => part.text).filter(Boolean).join('\n'),
        coverage:result.used_count+' of '+items.length+(items.length === 1 ? ' recording' : ' recordings'), segments:parts, made,
        sources:items.map(({id},i) => ({id, transcript:texts[i] && readable(texts[i])}))});
    } catch {
      rest(); await app.home();
      return app.rescue(mp3,'Spool story.mp3','Your story couldn’t be saved on this device. Download it before you leave this page.');
    }
    // Where each part sits in its recording isn't in the reply. The browser finds it by listening for the same loudness.
    try {
      const segments = await Promise.race([place(mp3,items,parts),new Promise((_,late) => setTimeout(late,6000))]);
      saved = await device.update(saved.id,{segments});
    } catch {}
    await app.reload();
    if (app.view() !== 'making') { rest(); return app.status('Your story is ready in the journal.'); }
    rest();
    open(app.items().find(item => item.id === saved.id) || saved,true);
  }
  // Loudness fifty times a second.
  async function contour(blob) {
    const sound = await new OfflineAudioContext(1,1,12000).decodeAudioData(await blob.arrayBuffer()), pcm = sound.getChannelData(0), levels = new Float32Array(Math.floor(pcm.length/240));
    for (let i = 0; i < levels.length; i++) { let sum = 0; for (let j = i*240; j < (i+1)*240; j++) sum += pcm[j]*pcm[j]; levels[i] = (sum/240)**.25; }
    return levels;
  }
  // The place in `whole` that rises and falls like `part`, if one stands out.
  function find(part,whole) {
    const n = part.length, mean = part.reduce((a,b) => a+b,0)/n, shape = part.map(v => v-mean), power = shape.reduce((a,v) => a+v*v,0), scores = [];
    for (let lag = 0; lag+n <= whole.length+4; lag++) {
      let sum = 0, square = 0, cross = 0;
      for (let i = 0; i < n; i++) { const v = whole[lag+i] || 0; sum += v; square += v*v; cross += shape[i]*v; }
      const spread = power*(square-sum*sum/n);
      scores.push(spread > 0 ? cross/Math.sqrt(spread) : 0);
    }
    const best = scores.reduce((top,v,i) => v > scores[top] ? i : top,0), other = Math.max(0,...scores.filter((_,i) => Math.abs(i-best) > 25));
    return scores[best] > .8 && scores[best]-other > .12 ? best/50 : null;
  }
  async function place(mp3,items,parts) {
    const story = await contour(mp3), wholes = [];
    for (const item of items) wholes.push(await contour(await device.read(item.id)));
    return parts.flatMap(part => {
      const piece = story.slice(Math.round(part.start_s*50),Math.round(part.end_s*50)), at = piece.length > 24 ? find(piece,wholes[part.source]) : null;
      return sentences(part,piece).map(row => at == null ? row : {...row, from_s:round(at+row.start_s-part.start_s), to_s:round(Math.min(items[part.source].duration,at+row.end_s-part.start_s))});
    });
  }
  const round = n => Math.round(n*100)/100;
  // The reply times whole parts. Sentences inside one are found at the pauses nearest to where their length puts them.
  function sentences(part,levels) {
    const texts = part.text.match(/[^.?!…]+[.?!…]*["'”’)]*\s*/g) || [part.text];
    if (texts.length < 2 || levels.length < 60) return [part];
    const out = [], all = part.text.length, calm = i => { let sum = 0; for (let j = i-3; j <= i+3; j++) sum += levels[j] ?? 0; return sum; };
    let read = 0, from = 0;
    texts.forEach((text,i) => {
      read += text.length;
      let end = levels.length;
      if (i < texts.length-1) {
        const guess = Math.round(levels.length*read/all), reach = 60;
        let least = Infinity;
        for (let j = Math.max(from+15,guess-reach); j <= Math.min(levels.length-15,guess+reach); j++) {
          const cost = calm(j)*(1+.5*Math.abs(j-guess)/reach);
          if (cost < least) { least = cost; end = j; }
        }
        if (end >= levels.length || end <= from) return;
      }
      out.push({...part, text:part.text.slice(out.length ? out.read : 0,read).trim(), start_s:round(part.start_s+from/50), end_s:round(i < texts.length-1 ? part.start_s+end/50 : part.end_s)});
      out.read = read; from = end;
    });
    return [...out];
  }

  // ---- the player
  function open(item,arriving) {
    const segments = item.segments?.length ? item.segments : [{start_s:0, end_s:item.duration, text:item.transcript || ''}], sources = item.made?.sources || [];
    app.silence();
    app.story(item);
    const held = app.items();
    hang(sources.map(({id,name,duration,color}) => { const own = held.find(other => other.id === id); return {id, item:own, name:own ? app.titleOf(own) : name, duration, color}; }));
    length = item.duration;
    segments.forEach((part,i) => {
      const last = cuts.at(-1), row = sources.length ? rows[part.source] : null;
      if (last && part.cut != null && last.cut === part.cut) { last.v = part.end_s; if (part.to_s != null) last.b = part.to_s; return; }
      cuts.push({cut:part.cut ?? i, row, color:row?.color || app.recolor(part.color) || app.colorOf(item), u:part.start_s, v:part.end_s, a:part.from_s, b:part.to_s});
    });
    app.watch(item.id,paint);
    state = 'woven'; since = arriving && lively() ? now() : -1e6; time = original = hover = null;
    seek.max = length; seek.value = 0; seek.hidden = $('times').hidden = false;
    tell.disabled = false;
    $('at').textContent = clock(0); $('whole').textContent = clock(Math.max(1,Math.round(length)));
    $('storyTitle').textContent = app.titleOf(item);
    $('storyMeta').replaceChildren(node('time',app.date(item.created)),...(item.coverage ? [node('span',item.coverage)] : []),...(item.edited ? [node('span','Words edited')] : []));
    $('storyMenu').replaceChildren(app.menuFor(item));
    const host = $('telling'), fresh = host.cloneNode(false);
    host.replaceWith(fresh);
    let lastRow, group = -1;
    const groups = [];
    words = create(fresh,{onseek:part => app.play(item,deck,part.start_s), onedit:() => app.save(item,words), before:(part,i) => {
      const row = sources.length ? rows[part.source] : null;
      if (i && row === lastRow) return null;
      lastRow = row; groups[++group] = [];
      if (!row) return null;
      const head = node('p','','from');
      head.append(node('b',row.name),node('span',new Date(sources[part.source].created).toLocaleDateString(undefined,{month:'short',day:'numeric'})));
      head.style.setProperty('--part',row.color);
      if (row.item) {
        const button = node('button','','original');
        button.type = 'button'; button.dataset.id = row.id;
        button.append(icon('headset'),node('span','Play original'));
        button.onclick = () => original?.row === row ? app.play(row.item) : hear(row,part.from_s ?? 0);
        head.append(button);
      } else head.append(node('span','Original deleted'));
      groups[group].push(head);
      return head;
    }});
    let g = -1, was;
    for (const {el,data} of words.add(segments)) {
      const row = sources.length ? rows[data.source] : null;
      if (g < 0 || row !== was) g++;
      was = row; groups[g].push(el);
      el.style.setProperty('--part',app.recolor(data.color) || app.colorOf(item));
    }
    amend(false);
    app.show('story',$('storyTitle'));
    face(false);
    if (!arriving) return paint();
    app.status('Story saved on this device.');
    tell.focus({preventScroll:true});
    if (lively()) {
      // Each recording's words arrive with its thread.
      groups.forEach((els,i) => els.forEach(el => el.animate([{opacity:0, translate:'0 10px'},{opacity:1, translate:'0 0'}],{duration:420, delay:380+i*gap()*1000, easing:'cubic-bezier(.2,.8,.24,1)', fill:'backwards'})));
      tell.animate([{transform:'scale(.86)'},{transform:'scale(1.06)', offset:.5},{transform:'none'}],{duration:420, delay:950+(cuts.length-1)*gap()*1000, easing:'ease-out'});
    }
    paint();
  }
  function amend(on) {
    words.edit(on);
    $('editStory').textContent = on ? 'Done' : 'Edit words';
    $('editNote').hidden = !on;
  }
  $('editStory').onclick = () => { amend(!words.editing()); if (words.editing()) { app.silence(); words.parts[0]?.el.focus(); } };

  return {begin, pick, compose, open, stop, hang, paint, turns:() => app.view() === 'story' && length ? (time ?? 0)/length : 0,
    sending:() => sending, clear() { rows = []; cuts = []; state = 'idle'; words = null; strands.replaceChildren(); seek.hidden = $('times').hidden = true; },
    rename(item) { if (app.view() === 'story') $('storyTitle').textContent = app.titleOf(item); }};
};
