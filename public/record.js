'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const device = window.spoolDevice, coast = window.spoolCoast;
  const {wave, winding, fresh, out, short} = window.spoolThread, {clock, create, joined} = window.spoolWords;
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
  let promptIndex = 0;
  $('another').onclick = event => {
    promptIndex = (promptIndex + 1) % prompts.length;
    $('emptyTitle').textContent = prompts[promptIndex];
    if (event.detail && !reduced.matches) {
      $('emptyTitle').animate([{transform:'translateY(7px)',opacity:.25}, {transform:'none',opacity:1}],settle);
      $('another').querySelector('svg').animate([{transform:'rotate(-190deg)'},{transform:'none'}],settle);
    }
  };
  const hint = $('saveHint').textContent;
  let items = [], busy = true, live = false, started, installPrompt;
  let view = 'journal', picking = false, selected = [], ordered = false, filter = 'all', current;
  const opened = new Set();   // entries whose words are unfolded
  const date = ms => new Date(ms).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  const list = (dl, details) => dl.replaceChildren(...Object.entries(details).flatMap(([label,value]) => [node('dt',label),node('dd',String(value))]));
  let dismiss;
  function status(text, error = false, el = $('message')) {
    el.textContent = text;
    el.classList.toggle('error', error);
    if (el !== $('message')) return;
    clearTimeout(dismiss);
    if (!text || error) return;
    const fade = () => { dismiss = setTimeout(() => { el.textContent = ''; }, 2800 + text.length*30); };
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
      device.update(item.id,fields).catch(() => unsaved(fields.transcript));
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
  const titleOf = item => {
    if (item.title) return item.title;
    if (item.kind === 'story') return new Date(item.created).toLocaleDateString('en',{weekday:'long'}) + ' story';
    if (!item.rate) return item.name.replace(/\.(wav|webm|m4a|aac|mp3|ogg|flac|mp4)$/i,'');
    const hour = new Date(item.created).getHours();
    return (hour < 5 ? 'Late night' : hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening') + ' note';
  };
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
  function today() {
    if (!live) $('heading').textContent = new Date().toLocaleDateString(undefined,
      {weekday:'long',month:'long',day:'numeric'});
  }
  today();
  $('storage').onclick = event => {
    event.stopPropagation();
    const panel = document.querySelector('.tools details');
    panel.open = true;
    panel.querySelector('summary').focus();
    window.scrollTo(0,0);
  };

  // ---- one sheet of paper, several pages. Going back is one step, by button, key or gesture.
  const loom = $('loom'), sheet = $('library'), mic = $('record'), entries = $('entries');
  const paging = () => getComputedStyle(sheet).overflowY === 'auto' ? sheet : document.scrollingElement;
  const round = () => loom.hidden ? mic : $('tell');
  let away = !!history.state?.away, skip = 0, kept = 0;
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
    else if (view === 'compose') show('journal',entries.querySelector(':checked') || $('next'),() => story.pick(chosen()));
    else if (view === 'making') story.stop();
    else if (view === 'story') home(current?.id);
    else if (picking) { home(); $('weave').focus({preventScroll:true}); }
  }
  // Turns to a page. The sheet slides, and the round button glides to its new place with its thread.
  function show(next, focus, change) {
    const was = document.body.dataset.view, first = document.body.classList.contains('first');
    const top = sheet.getBoundingClientRect().top, spot = round().getBoundingClientRect();
    if (was === 'journal') kept = paging().scrollTop;
    closeMore();
    view = next;
    if (next === 'live' || next === 'story') { picking = ordered = false; selected = []; }
    change?.();
    const name = view === 'journal' && picking ? 'pick' : view, bare = name === 'journal' && !items.length, turned = name !== was;
    if (turned) silence();
    document.body.dataset.view = name;
    document.body.classList.toggle('first',bare);
    if (bare) $('heading').before($('empty')); else entries.after($('empty'));
    for (const page of sheet.querySelectorAll('.view')) page.hidden = page.id !== view;
    loom.hidden = name === 'journal' || name === 'live';
    document.querySelector('.transport').hidden = !loom.hidden;
    if (turned) paging().scrollTop = name === 'journal' ? kept : 0;
    controls();
    repaint();
    story.paint();
    focus?.focus({preventScroll:true});
    sync();
    if (lively() && (turned || bare !== first)) {
      const shift = Math.max(-sheet.getBoundingClientRect().top,top-sheet.getBoundingClientRect().top), at = round().getBoundingClientRect();
      if (shift) sheet.animate([{transform:`translateY(${shift}px)`},{transform:'none'}],glide);
      if (turned) $(view).animate([{opacity:0},{opacity:1}],{duration:240, easing:'ease-out'});
      if (spot.width && at.width) round().animate([{transform:`translate(${spot.left+spot.width/2-at.left-at.width/2}px,${spot.top+spot.height/2-at.top-at.height/2}px) scale(${spot.width/at.width})`},{transform:'none'}],glide);
    }
    cord.draw();
  }
  const rowOf = id => id && [...entries.children].find(li => li.dataset.id === id);
  // Back to the journal, at entry `id`. `page` is the text that becomes that entry's words.
  function home(id, page) {
    const from = page?.getBoundingClientRect();
    if (page) opened.add(id);
    picking = ordered = false; selected = [];
    show('journal',null,display);
    story.clear();
    const li = rowOf(id);
    if (!li) return;
    li.scrollIntoView({block:'nearest'});
    (li.querySelector('.opener') || li.querySelector('.play')).focus({preventScroll:true});
    const text = li.querySelector('.words');
    if (!from || !text || !lively()) return;
    const to = text.getBoundingClientRect();
    text.animate([{transform:`translate(${from.left-to.left}px,${from.top-to.top}px)`},{transform:'none'}],glide);
  }
  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      if (moreOpen) { moreOpen.querySelector('button').focus(); closeMore(); }
      else if (view === 'journal' && !$('find').hidden) $('endSearch').click();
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
    const locked = busy || live;
    mic.disabled = busy;
    $('recordText').textContent = live ? 'Stop and save' : 'Record';
    mic.title = live ? 'Stop and save' : 'Record up to 90 seconds';
    $('import').disabled = locked;
    $('weave').hidden = picking || !items.some(item => item.kind === 'take');
    $('weave').disabled = locked;
    entries.inert = locked;
    document.querySelector('#journal > .bar').hidden = picking;
    $('filters').hidden = picking || !items.length;
    $('filters').inert = locked;
    $('selectionBar').hidden = !picking;
    $('next').disabled = locked || !selected.length;
    const duration = chosen().reduce((sum,item) => sum + item.duration, 0);
    $('selection').textContent = picking ? selected.length + ' chosen, ' + clock(Math.round(duration)) : '';
    for (const box of entries.querySelectorAll('[type=checkbox]')) {
      box.checked = selected.includes(box.value);
      box.disabled = !box.checked && selected.length >= 3;
    }
  }
  function pick(id) {
    story.begin();
    picking = true; ordered = false; selected = id ? [id] : [];
    filter = 'all';
    endSearch();
    show('journal',null,display);
    story.pick(chosen());
    entries.querySelector('[type=checkbox]:checked, [type=checkbox]')?.focus({preventScroll:true});
  }
  $('weave').onclick = () => pick();
  $('next').onclick = () => { if (!busy && !live && selected.length) story.compose(chosen()); };
  document.addEventListener('click',event => { if (event.target.closest('.back')) stepBack(); });
  $('filters').onclick = event => {
    const tab = event.target.closest('[data-kind]');
    if (!tab || tab.dataset.kind === filter) return;
    const from = document.querySelector('.tabs [aria-pressed=true]').getBoundingClientRect();
    filter = tab.dataset.kind;
    display();
    if (event.detail && !reduced.matches && 'pseudoElement' in KeyframeEffect.prototype) {
      const to = tab.getBoundingClientRect();
      tab.animate([{transform:'translateX(' + (from.left - to.left) + 'px) scaleX(' + from.width/to.width + ')'},
        {transform:'none'}], {...settle, pseudoElement:'::after'});
    }
  };
  function endSearch() {
    $('query').value = '';
    $('find').hidden = true;
    $('searchButton').setAttribute('aria-expanded','false');
  }
  $('searchButton').onclick = () => {
    if (!$('find').hidden) return $('endSearch').click();
    $('find').hidden = false;
    $('searchButton').setAttribute('aria-expanded','true');
    $('query').focus();
  };
  $('query').oninput = () => display();
  $('endSearch').onclick = () => { endSearch(); display(); $('searchButton').focus(); };
  $('showAll').onclick = () => { filter = 'all'; $('endSearch').click(); };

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

  // Every recording is one length of thread; a story keeps the colour of each note it came from.
  let arrived;
  function drawWave(canvas, item, position) {
    const w = canvas.clientWidth, h = canvas.clientHeight, samples = waves.get(item.id);
    if (!w) return;
    const pen = fresh(canvas), accent = shade(colorOf(item));
    const base = {y:h/2, h:h-4, line:2.6, pitch:5.4};
    if (!samples) return wave(pen,[0,0],{...base, x:2, w:w-4, color:accent, alpha:.4});
    const paint = to => wave(pen,samples,{...base, x:2, w:(w-4)*to, to,
      color:s => shade(item.segments?.find(part => part.end_s > s*item.duration)?.color) || accent,
      alpha:s => position && s > position ? .32 : 1});
    if (arrived !== item.id || !lively()) return paint(1);
    // A recording that has just been saved runs in from the left.
    arrived = null;
    const from = performance.now();
    (function run(now) {
      const t = out((now-from)/900);
      if (!canvas.isConnected) return;
      fresh(canvas); paint(Math.max(.01,t));
      if (t < 1) requestAnimationFrame(run);
    })(from);
  }
  const repaint = () => { for (const canvas of entries.querySelectorAll('canvas')) canvas.paint(); };
  addEventListener('resize',repaint);
  new MutationObserver(repaint)
    .observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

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
        audio.onerror = () => status('Could not play this entry. Try exporting a copy.', true);
        li.append(audio);
      } else if (!player) return;
      if (at != null) player.currentTime = at;
      else if (!player.paused) return player.pause();
      await player.play();
    } catch (error) {
      if (!player && playbackId === item.id) playbackId = null;
      if (error.name !== 'AbortError') status('Could not play this entry. Try exporting a copy.', true);
    }
  }
  function playerControls(item, li) {
    const playButton = action('Play ' + titleOf(item),'play','play',() => play(item, li));
    const track = node('div','','track'), picture = node('canvas'), seek = node('input');
    picture.dataset.id = item.id;
    seek.type = 'range';
    seek.min = 0;
    seek.max = item.duration;
    seek.step = '0.05';
    seek.value = 0;
    seek.setAttribute('aria-label','Seek in ' + titleOf(item));
    const length = clock(Math.max(1,Math.round(item.duration)));
    const elapsed = node('span',length,'duration');
    picture.paint = () => drawWave(picture, item, seek.valueAsNumber / item.duration);
    peaks.observe(picture);
    const preview = node('span','','seekPreview');
    preview.setAttribute('aria-hidden','true');
    track.append(picture, seek, preview);
    seek.onpointermove = event => {
      const ratio = Math.max(0, Math.min(1,event.offsetX / seek.offsetWidth));
      preview.textContent = clock(ratio * item.duration);
      preview.style.left = ratio*100 + '%';
    };
    seek.onpointerleave = () => { preview.textContent = ''; };
    function moveHead(t) {
      track.style.setProperty('--head', Math.min(1,t/item.duration)*(track.offsetWidth-2) + 'px');
    }
    function update(t) {
      seek.value = t;
      moveHead(t);
      seek.setAttribute('aria-valuetext',clock(t) + ' of ' + length);
      elapsed.textContent = t > 0 || li.classList.contains('playing') ? clock(t) : length;
      picture.paint();
      li.words?.at(playbackId === item.id ? t : null);
    }
    let dragging = false;
    seek.oninput = () => { dragging = true; update(seek.valueAsNumber); };
    seek.onchange = () => {
      dragging = false;
      if (player && playbackId === item.id) player.currentTime = seek.valueAsNumber;
      else play(item,li,seek.valueAsNumber);
    };
    seek.onpointercancel = () => { dragging = false; };
    li.updatePlayer = t => { if (!dragging) update(t); };
    let frame;
    function advance() {
      if (!sounding() || playbackId !== item.id) return;
      if (!dragging) moveHead(player.currentTime);
      frame = requestAnimationFrame(advance);
    }
    li.setPlaying = playing => {
      cancelAnimationFrame(frame);
      if (playing && !reduced.matches) advance();
      li.classList.toggle('playing',playing);
      playButton.replaceChildren(icon(playing ? 'pause' : 'play'));
      playButton.setAttribute('aria-label',(playing ? 'Pause ' : 'Play ') + titleOf(item));
      playButton.title = playing ? 'Pause' : 'Play';
    };
    li.resetPlayer = () => {
      li.setPlaying(false);
      update(0);
    };
    return [playButton,track,elapsed];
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
    } catch { status('This entry could not be exported. Reopen the journal and try again.', true); }
  }
  function exportWords(item) {
    offer(new Blob([titleOf(item)+'\n'+date(item.created)+'\n\n'+item.transcript+'\n'],{type:'text/plain'}), titleOf(item)+'.txt');
  }
  function confirmDelete(item) {
    const modal = $('deleteDialog');
    modal.returnValue = '';
    $('deleteName').textContent = titleOf(item);
    modal.onclose = async () => {
      if (modal.returnValue !== 'remove') return;
      try {
        await device.remove(item.id);
        clearTimeout(waiting.get(item.id)?.timer); waiting.delete(item.id);
        await reload();
        if (view === 'story') home();
        status('Deleted from this device.');
      } catch { status('Could not remove this entry. Reopen the journal and try again.', true); }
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
        $('title').setCustomValidity('Enter a title.');
        return $('title').reportValidity();
      }
      try {
        await device.update(item.id, {title});
        modal.close();
        await reload();
        if (view === 'story') story.rename(current);
      } catch { modal.close(); status('Could not rename this entry. Check device storage.',true); }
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
  function menuFor(item) {
    const root = node('div','','more');
    const menu = node('div','','menu');
    menu.hidden = true;
    const button = action('Options for ' + titleOf(item),'more','options',() => {
      const show = menu.hidden;
      closeMore();
      if (show) {
        button.setAttribute('aria-expanded','true');
        menu.hidden = false;
        moreOpen = root;
        root.classList.toggle('up',menu.getBoundingClientRect().bottom > innerHeight - 12 &&
          button.getBoundingClientRect().top > menu.offsetHeight + 8);
      }
    });
    button.setAttribute('aria-expanded','false');
    function add(label, glyph, handler) {
      const b = action(label,glyph,glyph,() => { closeMore(); button.focus(); flush(); handler(items.find(({id}) => id === item.id) || item); });
      b.append(label);
      menu.append(b);
    }
    add('Rename','edit',rename);
    if (item.kind === 'take') add('Weave into story','weave',({id}) => pick(id));
    add('Export audio','install',exportAudio);
    if (item.transcript) add('Export words','text',exportWords);
    add('Delete','trash',confirmDelete);
    root.append(button,menu);
    return root;
  }

  // ---- the journal
  function describe(item) {
    const out = [], stamp = node('time',date(item.created));
    if (item.kind === 'story') {
      const kind = node('span','','kind');
      kind.append(icon('weave'),'Story');
      out.push(kind);
    }
    stamp.dateTime = new Date(item.created).toISOString();
    out.push(stamp);
    if (item.interrupted) out.push(node('span','Interrupted'));
    if (item.coverage) out.push(node('span',item.coverage,'coverage'));
    if (item.edited) out.push(node('span','Words edited'));
    return out;
  }
  function gist(item, term) {
    const p = node('p','','excerpt'), text = item.transcript || 'No words', at = term ? text.toLocaleLowerCase().indexOf(term) : -1;
    const from = at < 60 ? 0 : text.lastIndexOf(' ',at-40)+1;
    if (at < 0) p.textContent = text;
    else p.append((from ? '…' : '')+text.slice(from,at),node('mark',text.slice(at,at+term.length)),text.slice(at+term.length));
    return p;
  }
  // The words of a recording: two lines of them, or all of them to read, tap and correct.
  function reading(item, li) {
    const wrap = node('div','','reading'), term = $('query').value.toLocaleLowerCase().trim();
    if (item.kind === 'story' || picking) {
      const text = gist(item,term);
      if (!picking) text.onclick = () => { if (getSelection().isCollapsed) story.open(item); };
      wrap.append(text);
      return wrap;
    }
    const fold = action('','down','expand',toggle);
    let text;
    function toggle(event) {
      const height = wrap.offsetHeight;
      if (opened.has(item.id)) opened.delete(item.id); else opened.add(item.id);
      fill();
      if (!reduced.matches && event.detail) wrap.animate([{height:height+'px'},{height:wrap.offsetHeight+'px'}],settle);
    }
    function amend(on, button, says) {
      if (on) silence();
      text.edit(on);
      li.classList.toggle('editing',on);
      button.textContent = on ? 'Done' : 'Edit words';
      says.hidden = !on;
      if (on) return text.parts.find(part => !part.el.hidden)?.el.focus();
      flush();
      li.querySelector('.meta').replaceChildren(...describe(item));
      if (late) { late = false; reload(); }
    }
    function fill() {
      const open = opened.has(item.id), says = open ? 'Close the words' : 'Read the words';
      fold.setAttribute('aria-expanded',String(open));
      fold.setAttribute('aria-label',says);
      fold.title = says;
      wrap.classList.toggle('open',open);
      li.classList.remove('editing');
      text = li.words = null;
      if (!open) {
        const short = gist(item,term);
        short.onclick = event => { if (getSelection().isCollapsed) toggle(event); };
        return wrap.replaceChildren(short,fold);
      }
      const page = node('div','','words'), foot = node('div','','amend'), button = node('button','Edit words'), note = node('p','Only the words change. The recording stays as it was said.','soft');
      page.style.setProperty('--part',colorOf(item));
      text = li.words = create(page,{onseek:part => play(item,li,part.start_s), onedit:() => save(item,text)});
      text.add(item.segments?.length ? item.segments.map(part => ({...part})) : [{text:item.transcript || ''}]);
      button.type = 'button';
      button.onclick = () => amend(!text.editing(),button,note);
      note.hidden = true;
      foot.append(button,note,fold);
      wrap.replaceChildren(page,foot);
      if (playbackId === item.id) text.at(time());
    }
    fill();
    return wrap;
  }
  function entry(item) {
    const li = node('li','','entry');
    li.dataset.id = item.id;
    li.style.setProperty('--entry-color',colorOf(item));
    const [playButton,track,duration] = playerControls(item,li);
    const info = node('div','','info'), title = node('h2'), meta = node('div','','meta');
    if (item.kind === 'story' && !picking) {
      const open = node('button',titleOf(item),'opener');
      open.type = 'button';
      open.onclick = () => story.open(item);
      title.append(open);
    } else title.textContent = titleOf(item);
    meta.append(...describe(item));
    info.append(title,meta);
    li.append(playButton,info,track,duration);
    if (picking) {
      const mark = node('label','','choose'), box = node('input');
      box.type = 'checkbox';
      box.value = item.id;
      box.setAttribute('aria-label', 'Include ' + titleOf(item));
      box.onchange = () => {
        if (box.checked) selected.push(item.id); else unpick(item.id);
        // Oldest first, until someone puts them in an order of their own.
        if (!ordered) selected = items.filter(({id}) => selected.includes(id)).reverse().map(({id}) => id);
        story.pick(chosen(),track.firstElementChild);
        controls();
      };
      mark.append(box);
      li.append(mark);
      li.onclick = e => { if (!e.target.closest('button, label, input, .track')) box.click(); };
    } else li.append(menuFor(item));
    if (item.transcript || item.edited) li.append(reading(item,li));
    return li;
  }
  function unpick(id) { selected = selected.filter(other => other !== id); controls(); }

  function display() {
    closeMore();
    flush();
    if (activeRow instanceof Node) silence();
    peaks.disconnect();
    const term = $('query').value.toLocaleLowerCase().trim();
    const matches = items.filter(item => (picking ? item.kind === 'take' : filter === 'all' || filter === item.kind)
      && (!term || [titleOf(item),item.transcript].some(v => v?.toLocaleLowerCase().includes(term))));
    for (const tab of document.querySelectorAll('[data-kind]')) {
      tab.setAttribute('aria-pressed',String(tab.dataset.kind === filter));
    }
    const moving = lively() && entries.childElementCount && document.activeElement !== $('query');
    const previous = moving && new Map([...entries.children].map(row => [row.dataset.id, row.getBoundingClientRect().top]));
    entries.replaceChildren(...matches.map(entry));
    $('empty').hidden = matches.length > 0;
    $('showAll').hidden = !items.length;
    $('another').hidden = !!items.length;
    $('emptyTitle').textContent = !items.length ? prompts[promptIndex] :
      term ? 'No matching entries' : filter === 'story' ? 'No stories yet' : 'No recordings yet';
    $('emptyCopy').textContent = !items.length ? 'Tap the mic to record up to 90 seconds.' :
      term ? 'Try another title, or a few words you remember saying.' :
      filter === 'story' ? 'Choose up to three recordings to weave your first story.' : 'Tap the microphone to record.';
    controls();
    repaint();
    if (moving) {
      for (const row of entries.children) {
        const {top,bottom} = row.getBoundingClientRect();
        if (top > innerHeight) break;
        if (bottom < 0) continue;
        const delta = (previous.get(row.dataset.id) ?? top-14) - top;
        if (delta) row.animate([{transform:'translateY(' + Math.min(42,Math.max(-42,delta)) + 'px)',opacity:.5},
          {transform:'none',opacity:1}], settle);
      }
    }
  }
  async function reload() {
    items = await device.list();
    const ids = new Set(items.map(item => item.id));
    selected = selected.filter(id => ids.has(id));
    for (const id of waves.keys()) if (!ids.has(id)) waves.delete(id);
    if (current) current = items.find(item => item.id === current.id) || current;
    show(view,null,display);
  }
  // Words that arrive after a recording has ended change only the words of that row.
  async function renew(id) {
    const now = (await device.list()).find(item => item.id === id), item = items.find(item => item.id === id), li = rowOf(id);
    if (!now || !item) return;
    Object.assign(item,now);
    if (!li || li.classList.contains('editing')) return;
    li.querySelector('.reading')?.remove();
    if (item.transcript || item.edited) li.append(reading(item,li));
  }
  // Words that arrive after their page was left are added to the entry, even while it is being corrected.
  async function append(id, parts, heard) {
    flush();
    rowOf(id)?.words?.add(parts);
    try {
      await device.update(id,item => { const segments = [...item.segments || [],...parts]; return {segments, transcript:joined(segments), heard}; });
      await renew(id);
    } catch {}   // the entry was deleted
  }
  // Another tab may have changed the journal. Rebuild it only if one did, and never under someone typing or listening.
  let late = false;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return flush();
    today();
    const now = await device.list().catch(() => items);
    if (busy || live || view !== 'journal' || JSON.stringify(now) === JSON.stringify(items)) return;
    if (playbackId && !player?.paused || entries.querySelector('.editing')) late = true; else reload().catch(() => {});
  });

  const app = {$, node, icon, action, clock, date, list, device, reduced, waves, languages, titleOf, colorOf, shade, recolor, status, rescue, unsaved, later, save,
    show, home, back:stepBack, reload, renew, append, play, silence, time, sounding, watch, menuFor, unpick, view:() => view, items:() => items, moving:() => coast.moving(),
    story:item => item ? current = item : current, reorder(ids) { selected = ids; ordered = true; }, push:level => cord.push(level)};
  const captions = window.spoolCaptions.page(app), story = window.spoolStory(app);

  // The thread runs from the scarf to the round button and winds around it. While you record your voice
  // travels along it, and the spool is full at 90 seconds. A story winds it the same way as it plays.
  const cord = winding($('capture'),round,{live:() => live || sounding(), turns:() => live ? (performance.now()-started)/90000 : story.turns(),
    angle:() => document.body.classList.contains('first') ? -1.15 : .5});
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
      $('heading').textContent = left > 10 ? 'Recording' : left + (left === 1 ? ' second left' : ' seconds left');
    }
    cord.push(Math.sqrt(level)*1.15);
  }
  async function finish(meta, why, error, recovery) {
    live = busy = false;
    document.body.classList.remove('live');
    arrived = meta?.id;
    today();
    $('saveHint').textContent = hint;
    $('elapsed').textContent = big(0);
    const length = meta && clock(meta.duration);
    if (recovery) rescue(recovery,'Spool recording '+date(Date.now())+'.wav','This device had no room for the recording. It is still complete here.');
    else if (error) {
      status(error.name === 'NotAllowedError' ? 'Allow microphone access in site settings, or import a recording.'
        : error.name === 'NotFoundError' ? 'Connect a microphone, or import a recording.'
        : 'Recording stopped. Check your microphone and try again.', true);
    } else {
      status({stop:'Saved on this device.', limit:'90 seconds reached. Saved on this device.',
        hidden:'Recording stopped when you left Spool. '+length+' is saved.', mic:'The microphone was interrupted. '+length+' is saved.'}[why]);
      filter = 'all';
      endSearch();
    }
    controls();
    const landed = captions.finish(meta);
    try { await reload(); } catch { status('Could not load the journal. Check browser storage.', true); }
    await landed;
    if (view !== 'live' || live) return;
    if (captions.correcting()) $('leaveLive').hidden = false;
    else home(meta?.id,captions.page());
  }
  $('leaveLive').onclick = () => home(captions.id(),captions.page());
  mic.onclick = async () => {
    if (!isSecureContext) return status('Recording needs HTTPS. You can still import and play audio here.', true);
    if (busy) return;
    busy = true;
    controls();
    if (live) {
      $('recordText').textContent = 'Saving…';
      $('heading').textContent = 'Saving…';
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
      $('liveTitle').textContent = titleOf({created:Date.now(), rate:1});
      draw(0);
      $('heading').textContent = 'Recording';
      $('saveHint').textContent = 'Leaving Spool stops and saves this recording.';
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
        if (duration > 90) throw new Error('Each recording must be 90 seconds or less.');
        const created = Math.min(file.lastModified || Date.now(), Date.now());
        await device.saveTake(file, {name:file.name, created, duration, tint:(tint+added)%ink.length});
        added++;
      } catch (error) { reason = error.name === 'Error' ? error.message : 'Check available device storage.'; }
    }
    busy = false;
    if (added) { filter = 'all'; endSearch(); }
    await reload();
    status(added + ' saved on this device.' + (reason ? ' ' + (files.length - added) + ' skipped. ' + reason : ''), !!reason);
  };

  device.open().then(async () => {
    busy = false;
    await reload();
  }).catch(() => {
    busy = true;
    controls();
    status('Storage is unavailable. Allow site data in your browser and reopen Spool.', true);
  });
})();
