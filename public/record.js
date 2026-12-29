'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const device = window.spoolDevice, coast = window.spoolCoast;
  const {wind, turnsOf, winding, fresh, path, rope, ease, short} = window.spoolThread, {clock, create, joined} = window.spoolWords;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const lively = () => !reduced.matches && coast.moving();
  const settle = {duration:260, easing:'cubic-bezier(.22,1,.36,1)'};
  // The curve the thread uses, so a button and the thread around it move as one.
  const glide = {duration:420, easing:'cubic-bezier(.3333,0,.6667,1)'};
  const languages = {auto:'Auto-detect', en:'English', es:'Spanish', fr:'French',
    pt:'Portuguese', de:'German', yo:'Yorùbá', ha:'Hausa'};
  const prompts = ['What do you want to remember?', 'What made you laugh today?',
    'Which sound reminds you of home?', 'What’s something you almost said?',
    'What did you notice on your way home?', 'What are you looking forward to?'];
  let items = [], busy = true, live = false, started, installPrompt;
  let view = 'journal', picking = false, selected = [], ordered = false, current;
  const date = ms => new Date(ms).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  const list = (dl, details) => dl.replaceChildren(...Object.entries(details).flatMap(([label,value]) => [node('dt',label),node('dd',String(value))]));
  let dismiss;
  function status(text, error = false, el = $('message'), act) {
    el.textContent = text;
    if (act) el.append(act);
    el.classList.toggle('error', error);
    if (el !== $('message')) return;
    clearTimeout(dismiss);
    if (!text || error) return;
    const fade = () => { dismiss = setTimeout(() => { el.textContent = ''; }, act ? 9000 : 2800 + text.length*30); };
    if (document.hidden) document.addEventListener('visibilitychange',fade,{once:true}); else fade();
  }
  // Anything that couldn't be stored stays on the page with its own download.
  function rescue(blob, name, text, key = name) {
    const row = node('p','','rescue'), link = node('a','Download it');
    row.dataset.key = key;
    link.href = URL.createObjectURL(blob); link.download = name;
    link.onclick = () => row.classList.add('taken');
    row.append(text+' ',link);
    const old = [...document.querySelectorAll('.rescue')].find(el => el.dataset.key === key);
    if (old) old.replaceWith(row); else $('feedback').append(row);
  }
  const unsaved = text => rescue(new Blob([text],{type:'text/plain'}),'Spool words.txt','Your latest words couldn’t be saved on this device.','words');
  addEventListener('beforeunload', event => { if (story.sending() || document.querySelector('.rescue:not(.taken)')) event.preventDefault(); });

  // Saved after a pause in typing, or at once when Spool goes to the background.
  const waiting = new Map();
  function later(key, work, wait = 350) {
    clearTimeout(waiting.get(key)?.timer);
    const run = () => { waiting.delete(key); work(); };
    waiting.set(key,{run, timer:setTimeout(run,wait)});
  }
  function flush() { for (const {run,timer} of [...waiting.values()]) { clearTimeout(timer); run(); } }
  function save(item, text) {
    later(item.id,() => {
      const segments = text.segments().map(part => ({...part})), fields = {transcript:text.text(), edited:true};
      if (Number.isFinite(segments[0]?.start_s)) fields.segments = segments;
      Object.assign(item,fields);
      device.update(item.id,fields).then(backup.changed,() => unsaved(fields.transcript));
    });
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
  });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; });
  if (!isSecureContext) $('install').hidden = true;
  $('install').onclick = async () => {
    if (installPrompt) {
      const prompt = installPrompt;
      installPrompt = null;
      await prompt.prompt();
      return;
    }
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    $('instructions').textContent = apple
      ? 'In Safari, tap Share, then Add to Home Screen. Choose Open as Web App if offered. Open the new icon once while online.'
      : 'In your browser menu, choose Install Spool or Add to Home screen. Open the new icon once while online.';
    $('installHelp').showModal();
  };
  $('offlineStatus').textContent = 'Preparing offline recording…';
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('worker.js', {updateViaCache:'none'})
      .then(() => navigator.serviceWorker.ready)
      .then(() => { $('offlineStatus').textContent = 'Offline recording is available in this browser.'; })
      .catch(() => { $('offlineStatus').textContent = 'Stay online to reopen Spool in this browser.'; });
  } else $('offlineStatus').textContent = 'Stay online to reopen Spool in this browser.';

  // No red or orange: that belongs to the thread and the microphone.
  const ink = ['#4475ed','#c98200','#009885','#9661d8','#b8439f'];
  const atNight = ['#8fb1ff','#ffc457','#4fd3b8','#c3a0f5','#f29be0'];
  const before = {'#eb6a42':ink[1],'#cd4b80':ink[4]};   // stories saved with the first colours
  const recolor = saved => before[saved] || saved;
  const shade = (saved, color = recolor(saved)) => document.documentElement.dataset.theme === 'dark' ? atNight[ink.indexOf(color)] || color : color;
  // On the sky the colours are a step deeper, so thin thread still stands out.
  const deep = {'#4475ed':'#2454d6','#c98200':'#a56700','#009885':'#006e60','#9661d8':'#7139bd','#b8439f':'#9a2783'};
  const dark = () => document.documentElement.dataset.theme === 'dark', tone = color => dark() ? shade(color) : deep[recolor(color)] || color;
  const hourOf = ms => new Date(ms).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
  const midnight = ms => new Date(ms).setHours(0,0,0,0), ago = ms => Math.round((midnight(Date.now())-midnight(ms))/864e5);
  const dayOf = ms => ago(ms) < 7 ? new Date(ms).toLocaleDateString(undefined,{weekday:'long'})
    : new Date(ms).toLocaleDateString(undefined,{month:'short', day:'numeric', year:new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric'});
  const given = item => item.title || (!item.rate && item.kind === 'take' ? item.name.replace(/\.(wav|webm|m4a|aac|mp3|ogg|flac|mp4)$/i,'') : '');
  const titleOf = item => given(item) || dayOf(item.created)+(item.kind === 'story' ? ' story' : ' '+hourOf(item.created));
  function colorOf(item) {
    if (item.kind === 'story') return ink[0];
    return ink[item.tint ?? parseInt(item.id.slice(0, 6), 16) % ink.length] || ink[0];
  }
  function nextTint() {
    const recent = items.find(item => item.kind === 'take');
    return recent ? (ink.indexOf(colorOf(recent)) + 1) % ink.length : 0;
  }
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const ref = document.createElementNS(svg.namespaceURI,'use');
    svg.classList.add('icon');
    svg.setAttribute('aria-hidden','true');
    ref.setAttribute('href','#i-' + name);
    svg.append(ref);
    return svg;
  }
  function action(label, glyph, className, handler) {
    const b = node('button','',className);
    b.type = 'button';
    b.setAttribute('aria-label',label);
    b.title = label;
    b.append(icon(glyph));
    b.onclick = handler;
    return b;
  }
  // ---- one place, several things to do in it. Going back is one step, by button, key or gesture.
  const stage = $('capture'), loom = $('loom'), pages = $('library'), mic = $('record'), tell = $('tell'), entries = $('entries'), sky = $('journal');
  const round = () => mic.hidden ? tell : mic;
  let away = !!history.state?.away, skip = 0, kept = 0, turnedAt = -1e9;
  history.scrollRestoration = 'manual';
  function sync() {
    const root = view === 'journal' && !picking;
    if (!root && !away) { away = true; history.pushState({away:true},''); }
    else if (root && away) { away = false; skip++; history.back(); }
  }
  addEventListener('popstate',() => {
    if (skip) { skip--; return; }
    away = false;
    stepBack();
    sync();
  });
  function stepBack() {
    if (view === 'live') { if (live) mic.click(); else home(captions.id()); }
    else if (view === 'compose') show('journal',entries.querySelector('[aria-pressed=true]') || tell,display);
    else if (view === 'making') story.stop();
    else if (view === 'story') { if (!story.done()) home(current?.id); }
    else if (picking) { home(); $('weave').focus({preventScroll:true}); }
  }
  // The camera looks at the shore, up into older notes, or at the open sky behind a page of words.
  function camera(now) {
    cord.scene.look(view === 'journal' ? Math.abs(sky.scrollTop)*.9 : view === 'story' ? stage.clientHeight*.36 : 0,now);
  }
  sky.addEventListener('scroll',() => { if (view === 'journal') camera(performance.now()-turnedAt > 900); },{passive:true});
  function show(next, focus, change) {
    const was = document.body.dataset.view, spot = round().getBoundingClientRect();
    if (was === 'journal' || was === 'pick') kept = sky.scrollTop;
    closeMore();
    view = next;
    if (next === 'live' || next === 'story') { picking = ordered = false; selected = []; }
    change?.();
    const name = view === 'journal' && picking ? 'pick' : view, turned = name !== was;
    if (turned) { silence(); turnedAt = performance.now(); }
    document.body.dataset.view = name;
    document.body.classList.toggle('first',name === 'journal' && !items.length);
    for (const page of pages.querySelectorAll('.view')) page.hidden = page.id !== view;
    loom.hidden = !['compose','making','story'].includes(name);
    mic.hidden = name !== 'journal' && name !== 'live';
    tell.hidden = !mic.hidden;
    $('backWord').textContent = name === 'pick' || name === 'making' ? 'Cancel' : 'Back';
    if (turned) $(view).scrollTop = view === 'journal' ? kept : 0;
    controls();
    place();
    repaint();
    story.paint();
    focus?.focus({preventScroll:true});
    sync();
    camera(!turned);
    if (lively() && turned) {
      const at = round().getBoundingClientRect();
      if (view !== 'journal' || was !== 'pick') $(view).animate([{opacity:0},{opacity:1}],{duration:260, easing:'ease-out'});
      if (spot.width && at.width && (Math.abs(spot.left-at.left) > 1 || Math.abs(spot.top-at.top) > 1)) round().animate([{transform:`translate(${spot.left+spot.width/2-at.left-at.width/2}px,${spot.top+spot.height/2-at.top-at.height/2}px) scale(${spot.width/at.width})`},{transform:'none'}],glide);
      if (mic.hidden !== (was !== 'journal' && was !== 'live')) round().querySelector('.icon:not(.stop)')?.animate([{transform:'rotate(-40deg) scale(.5)',opacity:0},{transform:'none',opacity:1}],settle);
    }
    cord.draw();
  }
  const rowOf = id => id && [...entries.children].find(li => li.dataset.id === id);
  // Back among the notes, at note `id`.
  function home(id) {
    if (view === 'story') status('');
    picking = ordered = false; selected = [];
    show('journal',null,display);
    story.clear();
    catchUp();
    const li = rowOf(id);
    if (!li) return;
    if (li.at.y > sky.clientHeight*.5) li.scrollIntoView({block:'center'});
    li.querySelector('.coil').focus({preventScroll:true});
  }
  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      if (moreOpen) { moreOpen.querySelector('button').focus(); closeMore(); }
      else if (view === 'journal' && !$('find').hidden) $('endSearch').click();
      else if (view === 'journal' && !picking && sky.scrollTop) sky.scrollTo({top:0, behavior:lively() ? 'smooth' : 'instant'});
      else if (view !== 'live') stepBack();
    }
    if (event.code === 'Space' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey &&
        !event.target.closest('button,a,input,select,summary,label,[role]:not(.view)')) {
      event.preventDefault();
      round().click();
    }
  });

  const chosen = () => selected.map(id => items.find(item => item.id === id)).filter(Boolean);
  function controls() {
    const locked = busy || live, name = document.body.dataset.view;
    mic.setAttribute('aria-disabled',busy);
    $('recordText').textContent = live ? 'Stop and save' : 'Record';
    mic.title = live ? 'Stop and save' : 'Record up to 90 seconds';
    $('import').disabled = $('weave').disabled = locked;
    $('weave').hidden = !items.some(item => item.kind === 'take');
    $('searchButton').hidden = !items.length;
    entries.inert = locked;
    $('ask').hidden = !picking || view !== 'journal';
    // What Spool asked in the night, until there is a newer note.
    const asked = items.length && backup.question();
    $('wonder').hidden = !asked || live || picking || view !== 'journal' || !!$('query').value || items.some(item => item.kind === 'take' && item.created > asked.since);
    if (asked) $('wonder').textContent = asked.text;
    $('ask').textContent = !selected.length ? 'Tap up to three notes' : selected.length === 1 ? '1 note' : selected.length+' notes';
    if (picking && name === 'pick') {
      tell.disabled = locked || !selected.length;
      tell.replaceChildren($('waited') || '',icon('weave'));
      tell.title = 'Weave these notes'; tell.setAttribute('aria-label',tell.title);
    }
    for (const li of entries.children) if (picking) {
      const on = selected.includes(li.dataset.id);
      li.querySelector('.coil').setAttribute('aria-pressed',String(on));
    }
  }
  function pick(id) {
    story.begin();
    picking = true; ordered = false; selected = id ? [id] : [];
    endSearch();
    show('journal',null,display);
    (rowOf(id) || [...entries.children].find(li => !li.inert))?.querySelector('.coil').focus({preventScroll:true});
  }
  function toggle(item) {
    if (selected.includes(item.id)) selected = selected.filter(id => id !== item.id);
    else if (selected.length < 3) selected.push(item.id);
    else return status('Three notes at most.');
    // Oldest first, until someone puts them in an order of their own.
    if (!ordered) selected = items.filter(({id}) => selected.includes(id)).reverse().map(({id}) => id);
    controls();
    cord.draw();
  }
  const next = () => { if (!busy && !live && selected.length) story.compose(chosen()); };
  // Two ways to a story: Spool picks while someone sleeps, or they pick now.
  $('weave').onclick = () => { if (!backup.offer()) pick(); };
  $('pickNotes').onclick = () => { $('stories').close(); pick(); };
  document.addEventListener('click',event => { if (event.target.closest('.back')) { story.done(); stepBack(); } });
  function endSearch() {
    $('query').value = '';
    $('find').hidden = true;
    $('searchButton').setAttribute('aria-expanded','false');
  }
  $('searchButton').onclick = () => {
    $('find').hidden = false;
    $('searchButton').setAttribute('aria-expanded','true');
    $('query').focus();
  };
  $('query').oninput = () => { sky.scrollTop = 0; display(); };
  $('endSearch').onclick = () => { endSearch(); display(); $('searchButton').focus(); };
  $('privacy').onclick = () => $('privacySheet').showModal();

  // Decoded one at a time, and only for what is on screen. The samples never leave the device.
  const waves = new Map();
  let decoding = Promise.resolve();
  const decode = (id, wanted = () => true) => decoding = decoding.then(async () => {
    if (waves.has(id) || !wanted()) return;
    const sound = await new OfflineAudioContext(1,1,12000).decodeAudioData(await (await device.read(id)).arrayBuffer());
    const pcm = sound.getChannelData(0), bins = new Float32Array(Math.max(72,Math.round(sound.duration*8)));
    let max = .001;
    for (let i = 0; i < pcm.length; i++) {
      const index = Math.floor(i * bins.length / pcm.length);
      bins[index] += pcm[i] * pcm[i];
      max = Math.max(max, bins[index]);
    }
    waves.set(id, bins.map(v => (v/max)**.45));
  }).catch(() => {}); // The scrub range still works when a file can't be decoded.
  const peaks = new IntersectionObserver(seen => {
    for (const {isIntersecting, target} of seen) if (isIntersecting) {
      peaks.unobserve(target);
      decode(target.dataset.id,() => target.isConnected).then(() => target.isConnected && target.paint());
    }
  },{rootMargin:'180px'});
  function watch(id, done) { if (!waves.has(id)) decode(id).then(done); }

  // Every note is one length of thread, wound up; a story keeps the colour of each note it came from.
  const tint = (item, plain = tone(colorOf(item))) => s => { const from = item.segments?.find(part => part.color && part.end_s > s*item.duration); return from ? tone(from.color) : plain; };
  const wound = (size,item) => ({x:size/2, y:size/2, r:size*.215, gap:size*.062, amp:size*.036, line:size > 130 ? 2.7 : 2.4, turns:turnsOf(item.duration), color:tint(item)});
  function drawCoil(canvas, item) {
    const size = canvas.clientWidth;
    if (!size) return;
    const pen = fresh(canvas), at = wound(size,item);
    pen.fillStyle = item.kind === 'story' ? getComputedStyle(canvas).color : tone(colorOf(item));
    pen.beginPath(); pen.arc(size/2,size/2,size*.155,0,Math.PI*2); pen.fill();
    wind(pen,waves.get(item.id) || [0,0],at);
  }
  const repaint = () => { for (const canvas of entries.querySelectorAll('canvas')) canvas.paint(); };
  addEventListener('resize',() => { place(); repaint(); camera(true); });
  new MutationObserver(repaint)
    .observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

  // Notes hang in the sky from the newest, just over the sea, up to the oldest. None of them line up.
  let ground = 0;
  function place() {
    const W = entries.clientWidth, H = sky.clientHeight;
    if (!W || view !== 'journal') return;
    const wide = W >= 700, rows = [...entries.children], larger = parseFloat(getComputedStyle(document.documentElement).fontSize)/16-1, step = (wide ? 240 : 178)+larger*48+(document.body.classList.contains('finding') ? 46 : 0), cols = wide ? Math.max(3,Math.min(rows.length > 8 ? 5 : 4,Math.floor(W/230))) : 2;
    const across = wide ? Math.min(W-80,cols*280) : Math.min(W-12,430);
    const margin = entries.getBoundingClientRect().left;
    rows.forEach((li,i) => {
      const seed = (parseInt(li.dataset.id.slice(4,8),16)||0)/65535-.5, row = Math.floor(i/cols), along = i%cols, col = row%2 && wide ? cols-1-along : along;
      const half = li.offsetWidth/2, x = Math.max(half,Math.min(W-half,(W-across)/2+across*(col+.5)/cols+seed*(wide ? 54 : Math.max(10,across/cols-134))));
      const y = wide ? row*step+Math.sin(col*1.9+row*.5)*46+46+seed*16 : i*step/2+seed*16+8;
      li.at = {x:margin+x,y};
      li.style.left = x+'px'; li.style.bottom = y+'px';
    });
    entries.style.height = Math.max(0,...rows.map(li => li.at.y))+(wide ? 190 : 176)+'px';
    ground = H-parseFloat(getComputedStyle(sky).paddingBottom);
  }
  // Behind the notes: the thread they hang on, and in choosing, a thread from each chosen note to the button.
  let veil = 0;
  const ties = new Map();
  function lines(pen, t, at) {
    const here = view === 'journal' && !live, moving = lively(), rise = Math.abs(sky.scrollTop);
    veil = moving ? veil+((here ? 1 : 0)-veil)*.14 : here ? 1 : 0;
    if (!entries.clientWidth || veil < .02) return;
    const coil = entries.querySelector('.coil canvas')?.offsetWidth/2 || 0, label = li => li.at.name ??= li.offsetHeight-li.querySelector('canvas').offsetTop-coil;
    const spot = li => [li.at.x,ground+rise-li.at.y-label(li)], rows = [...entries.children].filter(li => li.at), seen = rows.map(spot);
    const first = seen.findIndex(([,y]) => y < innerHeight+240), last = seen.findLastIndex(([,y]) => y > -240);
    const through = seen.slice(Math.max(0,first),last+1);
    if (through.length > 1) {
      // It ends where the notes fade, under the bar and over the button.
      const top = parseFloat(getComputedStyle(sky).paddingTop);
      pen.save(); pen.beginPath(); pen.rect(0,top,innerWidth,at ? at.cy-at.r-24-top : innerHeight); pen.clip();
      pen.globalAlpha = veil*(picking ? .1 : .2);
      rope(pen,path(through,6),{line:2, color:getComputedStyle(stage).color, offset:s => moving ? Math.sin(s*through.length*2.1-t*1.1)*5 : 0});
      pen.restore();
    }
    for (const id of selected) if (!ties.has(id)) ties.set(id,{k:moving ? 0 : 1});
    // Side by side in the order they hang, so no two cross on the way down.
    const order = [...ties.keys()].sort((a,b) => (rowOf(a)?.at?.x ?? 0)-(rowOf(b)?.at?.x ?? 0));
    for (const [id,tie] of ties) {
      const on = picking && selected.includes(id), li = rowOf(id), place = order.indexOf(id);
      tie.k = moving ? tie.k+((on ? 1 : 0)-tie.k)*.13 : on ? 1 : 0;
      tie.at = moving ? (tie.at ?? place)+(place-(tie.at ?? place))*.2 : place;
      if (!li?.at || !on && tie.k < .02) { ties.delete(id); continue; }
      if (!at) continue;
      const [x,y] = spot(li), item = items.find(item => item.id === id), R = at.r+at.gap*(2.3+tie.at), k = ease(tie.k);
      const color = tone(colorOf(item)), side = Math.sign(x-at.cx) || 1, lane = at.cx+(tie.at-(order.length-1)/2)*7, drop = at.cy-y, near = stage.clientWidth < 700;
      // They leave their notes on the inner side, meet in the middle and run down to the button together.
      const bow = path([[x-side*coil*.62,y+coil*.12],[(x+lane*2)/3,y+(near ? coil*.35 : drop*.14)],[lane,y+(near ? coil*1.1 : drop*.42)],[lane,at.cy-R*1.7],[at.cx+side*R*.8,at.cy-R*.6],[at.cx+side*R,at.cy]],6);
      rope(pen,bow,{shown:Math.min(1,k*1.6), line:2.6, color, offset:s => moving ? Math.sin(s*7-t*1.7+x)*4*Math.sin(s*Math.PI) : 0});
      pen.strokeStyle = color; pen.lineWidth = 2.6; pen.beginPath();
      pen.arc(at.cx,at.cy,R,side > 0 ? 0 : Math.PI,(side > 0 ? 0 : Math.PI)+side*Math.PI*2*Math.max(0,k*1.6-.6),side < 0); pen.stroke();
    }
  }

  // ---- playing. `li` is whatever shows it: a journal row, or the story's own player.
  let player, playbackId, activeRow, moreOpen;
  const time = () => player ? player.currentTime : null, sounding = () => !!player && !player.paused;
  function silence() {
    playbackId = null;
    if (!player) return;
    player.pause();
    player.onpause = player.ontimeupdate = player.onerror = null;
    const row = activeRow, audio = player;
    activeRow = player = null;
    row?.resetPlayer();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');
    audio.load();
    audio.remove();
  }
  async function play(item, li, at) {
    try {
      if (playbackId !== item.id) {
        silence();
        playbackId = item.id;
        const blob = await device.read(item.id);
        if (playbackId !== item.id) return;
        activeRow = li;
        const audio = player = new Audio(URL.createObjectURL(blob));
        audio.hidden = true;
        audio.onplay = () => li.setPlaying(true);
        audio.onpause = () => li.setPlaying(false);
        audio.ontimeupdate = () => li.updatePlayer(audio.currentTime);
        audio.onended = () => { silence(); li.ended?.(); };
        audio.onerror = () => status('This note won’t play. Try exporting it.', true);
        li.append(audio);
      } else if (!player) return;
      if (at != null) player.currentTime = at;
      else if (!player.paused) return player.pause();
      await player.play();
    } catch (error) {
      if (!player && playbackId === item.id) playbackId = null;
      if (error.name !== 'AbortError') status('This note won’t play. Try exporting it.', true);
    }
  }
  // ---- what can be done with an entry
  function offer(blob, name) {
    const a = node('a');
    a.href = URL.createObjectURL(blob);
    a.download = name.replace(/[\\/:*?"<>|]/g, '-');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function exportAudio(item) {
    try {
      const blob = await device.read(item.id);
      const ext = item.kind === 'story' ? '.mp3' : item.rate ? '.wav' : item.name.match(/\.[^.]+$/)?.[0] || '';
      const name = item.title || item.name;
      offer(blob, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext);
    } catch { status('This note couldn’t be exported. Reopen Spool and try again.', true); }
  }
  function exportWords(item) {
    offer(new Blob([titleOf(item)+'\n'+date(item.created)+'\n\n'+item.transcript+'\n'],{type:'text/plain'}), titleOf(item)+'.txt');
  }
  function confirmDelete(item) {
    const modal = $('deleteDialog');
    modal.returnValue = '';
    $('deleteName').textContent = titleOf(item);
    $('deleteReach').textContent = {here:'The sound and its words are removed from this device.',
      both:'The sound and its words are removed from this device and from your backup. Copies on your other devices stay.',
      later:'It is removed from this device now, and from your backup when you open it again.'}[backup.reach(item)];
    modal.onclose = async () => {
      if (modal.returnValue !== 'remove') return;
      try {
        await device.remove(item.id);
        backup.forget(item);
        clearTimeout(waiting.get(item.id)?.timer); waiting.delete(item.id);
        await reload();
        if (view === 'story') home();
        status('Deleted.');
      } catch { status('This note couldn’t be deleted. Reopen Spool and try again.', true); }
    };
    modal.showModal();
  }
  function rename(item) {
    const modal = $('renameDialog');
    $('title').value = titleOf(item);
    $('cancelName').onclick = () => modal.close();
    $('title').oninput = () => $('title').setCustomValidity('');
    $('renameForm').onsubmit = async event => {
      event.preventDefault();
      const title = $('title').value.trim();
      if (!title) {
        $('title').setCustomValidity('Enter a name.');
        return $('title').reportValidity();
      }
      try {
        await device.update(item.id, {title});
        modal.close();
        await reload();
        backup.changed();
        if (view === 'story') story.rename(current);
      } catch { modal.close(); status('The name couldn’t be saved. Free up space on this device and try again.',true); }
    };
    modal.showModal();
    $('title').select();
  }
  function closeMore() {
    if (!moreOpen) return;
    moreOpen.querySelector('.menu').hidden = true;
    moreOpen.querySelector('button').setAttribute('aria-expanded','false');
    moreOpen = null;
  }
  document.addEventListener('click',e => { if (!moreOpen?.contains(e.target)) closeMore(); });
  document.addEventListener('focusin',e => { if (!moreOpen?.contains(e.target)) closeMore(); });
  function popup(root) {
    const button = root.querySelector('.options'), menu = root.querySelector('.menu');
    button.onclick = () => {
      const show = menu.hidden;
      closeMore();
      if (!show) return;
      button.setAttribute('aria-expanded','true');
      menu.hidden = false;
      moreOpen = root;
    };
    return root;
  }
  popup($('things'));
  $('things').querySelector('.menu').addEventListener('click',event => { if (event.target.closest('#import,#install,#privacy')) closeMore(); });
  function menuFor(item) {
    const root = node('div','','more up'), menu = node('div','','menu'), button = action('More for '+titleOf(item),'more','options aid');
    menu.hidden = true;
    button.append(node('span','More'));
    button.setAttribute('aria-expanded','false');
    function add(label, glyph, handler) {
      const b = action(label,glyph,glyph,() => { closeMore(); button.focus(); flush(); handler(items.find(({id}) => id === item.id) || item); });
      b.append(label);
      menu.append(b);
    }
    if (item.transcript || item.edited) add('Edit words','edit',() => story.amend(true));
    if (item.night?.steps) add('What Spool did','moon',() => {
      const tell = window.spoolNight.teller($('nightLogSteps'));
      item.night.steps.forEach(tell);
      $('nightLog').showModal();
    });
    if (item.kind === 'take') add('Make a story','weave',({id}) => pick(id));
    add('Export sound','install',exportAudio);
    if (item.transcript) add('Export words','text',exportWords);
    add('Delete','trash',confirmDelete);
    root.append(button,menu);
    return popup(root);
  }

  // ---- the notes
  function gist(item, term) {
    const p = node('span','','gist'), text = item.transcript, at = term ? text.toLocaleLowerCase().indexOf(term) : -1;
    const from = at < 24 ? 0 : text.lastIndexOf(' ',at-14)+1;
    if (at < 0) p.textContent = text;
    else p.append((from ? '…' : '')+text.slice(from,at),node('mark',text.slice(at,at+term.length)),text.slice(at+term.length));
    return p;
  }
  function entry(item, i, all) {
    const li = node('li','','entry'), coil = node('button','','coil'), picture = node('canvas'), term = $('query').value.toLocaleLowerCase().trim();
    li.dataset.id = item.id;
    coil.type = 'button';
    picture.dataset.id = item.id;
    picture.style.setProperty('--slack',.215+.062*turnsOf(item.duration)+.05);
    picture.paint = () => drawCoil(picture,item);
    peaks.observe(picture);
    coil.append(picture,icon(picking ? 'check' : 'play'),node('b',given(item) || (item.kind === 'story' ? titleOf(item) : hourOf(item.created))),
      node('span',(item.kind === 'story' ? ', story, ' : ', ')+clock(Math.max(1,Math.round(item.duration)))+', '+date(item.created),'sr-only'));
    if (item.transcript) coil.append(gist(item,term));
    // Dates appear once, on the first note of each day.
    if (!i || midnight(all[i-1].created) !== midnight(item.created)) li.append(node('time',['Today','Yesterday'][ago(item.created)] || dayOf(item.created)));
    li.append(coil);
    if (picking && item.kind === 'story') li.inert = true;
    coil.onclick = () => picking ? toggle(item) : story.open(item,{from:picture.getBoundingClientRect(), playing:true});
    return li;
  }

  function display() {
    closeMore();
    flush();
    peaks.disconnect();
    const term = $('query').value.toLocaleLowerCase().trim();
    const matches = items.filter(item => !term || [titleOf(item),item.transcript].some(v => v?.toLocaleLowerCase().includes(term)));
    const moving = lively() && entries.childElementCount && view === 'journal';
    const previous = moving && new Map([...entries.children].map(li => [li.dataset.id, li.at]));
    document.body.classList.toggle('finding',!!term);
    entries.replaceChildren(...matches.map(entry));
    $('empty').hidden = matches.length > 0;
    $('emptyTitle').textContent = items.length ? 'Nothing found' : prompts[new Date().getDate()%prompts.length];
    $('emptyCopy').textContent = items.length ? '' : 'Tap and talk.';
    controls();
    place();
    repaint();
    if (moving) for (const li of entries.children) {
      const was = previous.get(li.dataset.id);
      if (li.dataset.id === arrived || !li.at || li.at.y > sky.clientHeight*2) continue;
      if (!was) li.animate([{opacity:0},{opacity:1}],settle);
      else if (was.x !== li.at.x || was.y !== li.at.y) li.animate([{transform:`translate(calc(-50% + ${was.x-li.at.x}px),${li.at.y-was.y}px)`},{transform:'translate(-50%,0)'}],{duration:560, easing:'cubic-bezier(.3,.05,.15,1)'});
    }
  }
  // A recording that has just been saved leaves the button wound up, and rises to its place.
  let arrived;
  function arrive() {
    const li = rowOf(arrived);
    arrived = null;
    if (!li || !lively() || view !== 'journal') return;
    const from = mic.getBoundingClientRect(), pic = li.querySelector('canvas'), to = pic.getBoundingClientRect();
    if (!to.width) return;
    const dx = from.left+from.width/2-to.left-to.width/2, dy = from.top+from.height/2-to.top-to.height/2, time = {duration:900, easing:'cubic-bezier(.3,0,.12,1)'};
    li.animate([{translate:`0 ${dy}px`},{translate:'0 0'}],time);
    li.animate([{transform:`translate(calc(-50% + ${dx}px),0)`},{transform:'translate(-50%,0)'}],{...time, easing:'cubic-bezier(.5,0,.2,1)'});
    pic.animate([{transform:'rotate(-540deg) scale(1.05)'},{transform:'none'}],time);
    li.querySelector('b').animate([{opacity:0},{opacity:0, offset:.7},{opacity:1}],time);
  }
  async function reload() {
    items = await device.list();
    const ids = new Set(items.map(item => item.id));
    selected = selected.filter(id => ids.has(id));
    for (const id of waves.keys()) if (!ids.has(id)) waves.delete(id);
    if (current) current = items.find(item => item.id === current.id) || current;
    show(view,null,display);
  }
  // Words that arrive after a recording has ended.
  async function renew(id) {
    const now = (await device.list()).find(item => item.id === id), item = items.find(item => item.id === id);
    if (now && item) Object.assign(item,now);
    backup.changed();
    if (view === 'journal' && rowOf(id)) display();
  }
  // Words that arrive after their page was left are added to the note, even while it is being corrected.
  async function append(id, parts, heard) {
    flush();
    if (view === 'story' && current?.id === id) story.add(parts);
    try {
      await device.update(id,item => { const segments = [...item.segments || [],...parts]; return {segments, transcript:joined(segments), heard}; });
      await renew(id);
    } catch {}   // the note was deleted
  }
  // Another tab may have changed the journal. Rebuild it only if one did.
  let missed = false;
  async function catchUp() {
    if (!missed || busy || live || view !== 'journal') return;
    missed = false;
    const now = await device.list().catch(() => items);
    if (!live && view === 'journal' && JSON.stringify(now) !== JSON.stringify(items)) reload().catch(() => {});
  }
  const refresh = () => { missed = true; return catchUp(); };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return flush();
    missed = true;
    catchUp();
  });

  const app = {$, node, icon, action, clock, date, list, device, reduced, waves, languages, titleOf, colorOf, shade, tone, tint, wound, recolor, status, rescue, unsaved, later, save, next, hourOf, dayOf, given,
    show, home, back:stepBack, flush, reload, renew, refresh, append, play, silence, time, sounding, watch, menuFor, rename, rowOf, view:() => view, picking:() => picking, items:() => items, moving:() => coast.moving(),
    story:item => item ? current = item : current, reorder(ids) { selected = ids; ordered = true; }, unpick(id) { selected = selected.filter(own => own !== id); }, push:level => cord.push(level)};
  const backup = window.spoolBackup(app);
  Object.assign(app,{related:backup.related, changed:backup.changed, controls});
  const captions = window.spoolCaptions.page(app);
  app.language = captions.language;
  const story = window.spoolStory(app);
  app.dress = story.dress;
  app.open = id => { const item = items.find(item => item.id === id); if (item && !live) story.open(item,{playing:true}); };

  // The thread runs from the scarf to the round button and winds around it. While you record your voice
  // travels along it, and the spool is full at 90 seconds. A story winds it the same way as it plays.
  const cord = winding(stage,round,{live:() => live || sounding(), turns:() => live ? (performance.now()-started)/90000 : story.turns(), low:true, extra:lines});
  coast.toggle($('motion'));
  // The installed app's opening: the logo winds up in the middle, then takes its place in the bar.
  if ('opening' in document.documentElement.dataset) {
    const box = document.createElement('div'), img = new Image(), home = document.querySelector('.logo img');
    box.className = 'opening'; box.setAttribute('aria-hidden','true'); img.alt = ''; img.src = '/spool.svg';
    img.style.filter = getComputedStyle(home).filter; box.append(img); document.body.append(box);
    const from = box.getBoundingClientRect(), to = home.getBoundingClientRect();
    const done = () => { box.remove(); home.style.visibility = ''; delete document.documentElement.dataset.opening; };
    home.style.visibility = 'hidden';
    short(img);
    document.body.animate([{opacity:1},{opacity:0}],{pseudoElement:'::after',duration:240,delay:1240,fill:'forwards'}).finished.then(done,done);
    // It rises before it crosses, so the way to the corner is an arc.
    const go = {duration:320, delay:960, fill:'forwards'};
    box.animate([{transform:'none'},{transform:`translateY(${to.top-from.top}px) scale(${to.width/from.width})`}],{...go, easing:'cubic-bezier(.3,0,.2,1)'});
    box.animate([{translate:'0'},{translate:to.left-from.left+'px'}],{...go, easing:'cubic-bezier(.5,0,.1,1)'});
    addEventListener('pointerdown',done,{once:true});
  }

  // ---- recording
  const big = seconds => clock(seconds).padStart(5,'0');
  function draw(level) {
    const elapsed = Math.min(90,(performance.now() - started) / 1000), left = Math.ceil(90-elapsed);
    if ($('elapsed').textContent !== big(elapsed)) {
      $('elapsed').textContent = big(elapsed);
      $('heading').textContent = left > 10 ? '' : left + (left === 1 ? ' second left' : ' seconds left');
    }
    cord.push(Math.sqrt(level)*1.15);
  }
  async function finish(meta, why, error, recovery) {
    live = busy = false;
    document.body.classList.remove('live');
    arrived = meta?.id;
    $('heading').textContent = '';
    $('elapsed').textContent = big(0);
    const length = meta && clock(meta.duration);
    if (recovery) rescue(recovery,'Spool recording '+date(Date.now())+'.wav','This device had no room for the note. It is still complete here.');
    else if (error) {
      status(error.name === 'NotAllowedError' ? 'Allow the microphone in site settings, or import a sound file.'
        : error.name === 'NotFoundError' ? 'Connect a microphone, or import a sound file.'
        : 'Recording stopped. Check your microphone and try again.', true);
    } else {
      const remove = node('button','Delete');
      remove.type = 'button';
      remove.onclick = () => confirmDelete(items.find(({id}) => id === meta.id) || meta);
      status({stop:'Saved.', limit:'90 seconds is the most. Saved.',
        hidden:'Recording stopped when you left Spool. '+length+' is saved.', mic:'The microphone was interrupted. '+length+' is saved.'}[why],false,$('message'),remove);
      endSearch();
    }
    controls();
    const landed = captions.finish(meta);
    try { await reload(); if (view === 'journal') arrive(); } catch { status('Your notes couldn’t be loaded. Allow site data in your browser and reopen Spool.', true); }
    await landed;
    backup.changed();
    if (view !== 'live' || live) return;
    if (captions.correcting()) $('leaveLive').hidden = false;
    else { home(meta?.id); arrive(); }
  }
  $('leaveLive').onclick = () => home(captions.id());
  mic.onclick = async () => {
    if (!isSecureContext) return status('Recording needs HTTPS. You can still import and play notes here.', true);
    if (busy) return;
    busy = true;
    controls();
    if (live) {
      $('recordText').textContent = 'Saving…';
      device.stop();
      return;
    }
    silence();
    flush();
    status('');
    $('recordText').textContent = 'Starting…';
    try {
      await device.start({tint:nextTint(), language:captions.language(), onLevel:draw, onChunk:captions.sound,
        onStop:finish, onError:(error, blob) => finish(null, '', error, blob)});
      started = performance.now();
      live = true;
      busy = false;
      document.body.classList.add('live');
      $('leaveLive').hidden = true;
      draw(0);
      sky.scrollTo({top:0, behavior:lively() ? 'smooth' : 'instant'});
      captions.begin();
      controls();
    } catch (error) { await finish(null, '', error); device.stop(); } // never leave the microphone on after an error
  };

  function durationOf(file) {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      const url = URL.createObjectURL(file);
      const timer = setTimeout(() => done(false), 12000);
      function done(ok) {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        if (ok && Number.isFinite(audio.duration) && audio.duration > 0) resolve(audio.duration);
        else reject(new Error('Choose a playable audio file.'));
      }
      audio.onloadedmetadata = () => done(true);
      audio.onerror = () => done(false);
      audio.preload = 'metadata';
      audio.src = url;
    });
  }
  $('import').onclick = () => $('files').click();
  $('files').onchange = async event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length || live || busy) return;
    busy = true;
    silence();
    controls();
    let added = 0, reason;
    const tint = nextTint();
    for (const file of files) {
      try {
        if (!file.size || file.size > 12000000) throw new Error('Choose audio up to 12 MB per file.');
        const duration = await durationOf(file);
        if (duration > 90) throw new Error('Each note must be 90 seconds or less.');
        const created = Math.min(file.lastModified || Date.now(), Date.now());
        await device.saveTake(file, {name:file.name, created, duration, language:captions.language(), tint:(tint+added)%ink.length});
        added++;
      } catch (error) { reason = error.name === 'Error' ? error.message : 'Check available device storage.'; }
    }
    busy = false;
    if (added) endSearch();
    await reload();
    if (added) backup.changed();
    status(added + ' saved.' + (reason ? ' ' + (files.length - added) + ' skipped. ' + reason : ''), !!reason);
  };

  // The first time on this device: where notes live, the language spoken, and a backup for those who want one.
  function welcome() {
    let known = true;
    try { known = localStorage.getItem('spool-spoken'); } catch {}
    if (known) return;
    if (items.length) {   // here from before there was a setup
      captions.speak(captions.language());
      for (const item of items) if (item.kind === 'take' && item.language === 'auto' && !item.transcript) {
        item.language = captions.language();
        device.update(item.id,{language:item.language}).catch(() => {});
      }
      return;
    }
    const sheet = $('setup'), language = $('setupLanguage');
    for (const [code,name] of Object.entries(languages)) language.add(new Option(name,code));
    language.value = captions.language();
    sheet.onclose = () => {
      captions.speak(language.value);
      if (sheet.returnValue === 'safe') $('backup').click();
      if (sheet.returnValue === 'nights') $('nightSet').click();
    };
    sheet.showModal();
  }
  device.open().then(async () => {
    busy = false;
    await reload();
    welcome();
    backup.start().finally(async () => {
      if (!$('setup').open) return;
      const safe = !$('backup').hidden && !$('backup').hasAttribute('data-on');
      if (safe && await backup.nights()) return;
      $('setupNight').hidden = true; $('setupSafe').hidden = !safe;
      $('setupGo').textContent = 'Start'; $('setupGo').classList.add('primary');
    });
  }).catch(() => {
    busy = true;
    controls();
    status('Storage is unavailable. Allow site data in your browser and reopen Spool.', true);
  });
})();
