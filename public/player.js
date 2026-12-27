(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const audio = $('audio'), seek = $('seek');

  const {wave, winding, fresh, sample} = window.spoolThread;
  let episodes = [], src = null, cuts = [], lineEls = [];
  let queue = null, active = -1, timer = 0, lastT = 0, answerExpiry;

  // ---------- formatting ----------
  const two = n => String(n).padStart(2, '0');
  function fmtT(s) {
    s = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
  }
  const LONG = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const SHORT = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
  function fmtD(v, f = LONG) {
    if (!v) return '';
    const m = ISO_DAY.exec(v);
    const d = m ? new Date(+m[1], m[2] - 1, +m[3]) : new Date(v); // YYYY-MM-DD stays on its local day
    return isNaN(d) ? String(v) : f.format(d);
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (tag === 'button') n.type = 'button';
    return n;
  }

  // ---------- playback ----------
  const dur = () => (Number.isFinite(audio.duration) && audio.duration) || (src && Number(src.duration_s)) || 0;
  const play = () => audio.play().catch(error => {
    if (error.name === 'NotAllowedError') setNotice('Press Play to start listening.');
  });

  function seekTo(t) {
    queue = null;
    const d = dur();
    audio.currentTime = Math.max(0, d ? Math.min(t, d) : t);
    tick();
  }
  function playSegments(list) {
    if (!src || !src.audio_url) return;
    queue = list.slice();
    audio.currentTime = queue[0].start_s;
    play();
    tick();
  }

  // The published edit, drawn as one thread. Passages from an earlier day keep their own colour.
  // Each day has its own colour, in the words and along the tape.
  const hue = date => `--note-${[...new Set(cuts.map(c => c.date))].indexOf(date) % 5}`;
  function levelAt(t) {
    const cut = cuts.find(c => t >= c.start_s && t < c.end_s);
    return cut?.waveform?.length ? sample(cut.waveform, (t - cut.start_s) / (cut.end_s - cut.start_s)) / 100 : 0;
  }
  function drawTape() {
    const canvas = $('bars'), w = canvas.clientWidth, h = canvas.clientHeight, d = dur();
    if (!w || !d) return;
    const pen = fresh(canvas), at = (audio.currentTime || 0) / d;
    const css = getComputedStyle(document.documentElement);
    const look = {y: h / 2, h: h - 10, line: w < 500 ? 3 : 3.8, pitch: w < 500 ? 5.4 : 7};
    const drawn = cuts.filter(c => c.waveform?.length);
    if (!drawn.length) return wave(pen, [0, 0], {...look, x: 3, w: w - 6, color: css.getPropertyValue('--note-0'), alpha: s => s > at ? .34 : 1});
    for (const cut of drawn) {
      const a = cut.start_s / d, b = Math.min(1, cut.end_s / d);
      wave(pen, cut.waveform.map(peak => peak / 100), {...look, x: 3 + (w - 6) * a, w: (w - 6) * (b - a),
        color: css.getPropertyValue(hue(cut.date)), alpha: s => a + s * (b - a) > at ? .34 : 1});
    }
  }

  function describe(cut, t) {
    const out = $('measure');
    const cue = cut?.measurements?.findLast(c => c.at <= t) || cut?.acoustics;
    const text = [cut?.role === 'flashback' ? 'Flashback' : '', fmtD(cut?.date, SHORT),
      cue?.wpm && cue.wpm + ' words/min', cue?.pause_before_s >= .35 && cue.pause_before_s.toFixed(1) + 's pause before',
      cut?.redacted?.some(r => t >= r.start_s && t < r.end_s) && 'Masked'].filter(Boolean).join(' · ');
    if (out.textContent !== text) out.textContent = text;
  }

  function tick() {
    let t = audio.currentTime || 0;
    const d = dur();
    if (queue && !audio.paused && t >= queue[0].end_s) {
      queue.shift();
      if (queue.length) t = audio.currentTime = queue[0].start_s;
      else { queue = null; audio.pause(); }
    }
    lastT = t;
    seek.max = d;
    seek.value = t;
    seek.setAttribute('aria-valuetext', d ? `${fmtT(t)} of ${fmtT(d)}` : fmtT(t));
    $('tNow').textContent = fmtT(t);
    $('tLeft').textContent = d ? '\u2212' + fmtT(d - t) : '';
    drawTape();

    const i = cuts.findIndex(c => t >= c.start_s && t < c.end_s);
    if (!$('measure').hidden) describe(cuts[i], t);
    if (i !== active) {
      if (lineEls[active]) lineEls[active].removeAttribute('aria-current');
      if (lineEls[i]) lineEls[i].setAttribute('aria-current', 'true');
      if (lineEls[i] && !audio.paused && !document.activeElement.closest('.fold')) lineEls[i].scrollIntoView({block: 'nearest'});
      active = i;
    }
  }

  function setNotice(text, btnLabel, onClick) {
    $('notice').hidden = !text;
    $('noticeText').textContent = text || '';
    const b = $('noticeBtn');
    b.hidden = !btnLabel;
    b.textContent = btnLabel || '';
    b.onclick = onClick || null;
  }

  function setSource(s) {
    clearTimeout(answerExpiry);
    if (src?.answer) $('askStatus').textContent = '';
    if (src?.delete_url) fetch(src.delete_url, {method:'DELETE'}).catch(() => {});
    src = s;
    queue = null; active = undefined; lastT = 0;
    cuts = (Array.isArray(s.cut_map) ? s.cut_map : [])
      .filter(c => c && Number.isFinite(c.start_s) && c.end_s > c.start_s);
    audio.pause();
    if (s.audio_url) audio.src = s.audio_url;
    else { audio.removeAttribute('src'); audio.load(); }
    audio.defaultPlaybackRate = audio.playbackRate = Number($('speed').value);

    document.body.classList.add('has-deck');
    lift();
    $('library').scrollTop = 0;
    $('now').hidden = $('controls').hidden = false;
    $('title').textContent = s.title;
    $('meta').textContent = s.meta;
    $('measure').hidden = !cuts.some(c => c.acoustics || c.redacted?.length);
    $('clearAsk').hidden = !s.answer;
    const versions = $('versions');
    versions.replaceChildren();
    for (const [key, id] of Object.entries(s.versions || {})) {
      const ep = episodes.find(e => e.id === id);
      if (!ep) continue;
      const b = el('button', '', key === 'story' ? 'Story' : 'Original order');
      b.setAttribute('aria-pressed', String(key === s.lens));
      b.onclick = () => {
        if (key === s.lens) return;
        const resume = !audio.paused;
        pendingSample?.abort();
        selectEpisode(ep);
        if (resume) play();
        versions.querySelector('[aria-pressed=true]')?.focus();
      };
      versions.append(b);
    }
    versions.hidden = versions.childElementCount < 2;
    setStatus('');
    setNotice(s.audio_url ? '' : 'This story has no audio.');
    for (const id of ['seek', 'back', 'play', 'fwd', 'speed']) $(id).disabled = !s.audio_url;

    renderTranscript();
    for (const b of $('episodes').querySelectorAll('button')) {
      if (!s.sample && b.dataset.id === String(s.id)) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: 'Spool' });
    }
    tick();
  }

  function selectEpisode(ep) {
    setSource({
      id: ep.id,
      lens: ep.lens, versions: ep.versions,
      title: ep.title || 'Untitled',
      meta: [ep.date_range, ep.duration_s ? fmtT(ep.duration_s) : ''].filter(Boolean).join('  /  '),

      audio_url: ep.audio_url, duration_s: ep.duration_s,
      cut_map: ep.cut_map, transcript: ep.transcript,
    });
  }

  // ---------- transcript ----------
  function renderTranscript() {
    const box = $('transcript');
    box.replaceChildren();
    lineEls = [];
    let day = null;
    cuts.forEach((c, i) => {
      if (c.date !== day) {
        day = c.date;
        const h = el('h3');
        const t = el('time', '', fmtD(c.date, DAY));
        if (ISO_DAY.test(c.date || '')) t.dateTime = c.date;
        h.append(t);
        h.style.setProperty('--part', `var(${hue(c.date)})`);
        box.append(h);
      }
      const b = el('button', 'line');
      b.append(el('span', 'tc', fmtT(c.start_s)), el('span', 'tx', c.text || ''));
      b.style.setProperty('--part', `var(${hue(c.date)})`);
      b.onclick = () => playSegments([c]);
      box.append(b);
      lineEls[i] = b;

      if (!Number.isInteger(c.recall_index) || c.recall_index < 0 || c.recall_index >= i) return;
      const e = cuts[c.recall_index];
      const wrap = el('div', 'recall');
      const via = { Local: 'local search', Pinecone: 'Pinecone', 'Pinecone + local': 'Pinecone and local search' };
      if (via[c.recall]) wrap.append(el('p', '', 'Earlier passage found by ' + via[c.recall] + '.'));
      if (e) {
        const same = e.date === c.date;
        const later = el('button', '', same ? 'This passage only' : fmtD(c.date, SHORT) + ' only');
        const both = el('button', '', same ? 'Earlier passage, then this' : `${fmtD(e.date, SHORT)}, then ${fmtD(c.date, SHORT)}`);
        later.onclick = () => playSegments([c]);
        both.onclick = () => playSegments([e, c]);
        const row = el('div');
        row.append(later, both);
        wrap.append(row);
      }
      if (wrap.firstChild) box.append(wrap);
    });
    if (!cuts.length) {
      const text = src && typeof src.transcript === 'string' ? src.transcript.trim() : '';
      box.append(text ? el('p', 'plain', text) : el('p', 'none', 'No transcript for this recording.'));
    }
    $('transcriptSec').hidden = false;
  }

  // ---------- episodes ----------
  function renderEpisodes() {
    const list = $('episodes');
    list.replaceChildren();
    for (const ep of episodes) {
      const b = el('button', 'ep');
      b.dataset.id = String(ep.id);
      b.append(
        el('span', 'when', fmtD(ep.published_at)),
        el('span', 'name', ep.title || 'Untitled'),
        el('span', 'dur', ep.duration_s ? fmtT(ep.duration_s) : ''));
      if (src && !src.sample && src.id === ep.id) b.setAttribute('aria-current', 'true');
      b.onclick = () => {
        pendingSample?.abort();
        if (!src || src.sample || src.id !== ep.id) selectEpisode(ep);
      };
      const li = el('li');
      li.append(b);
      list.append(li);
    }
    $('episodesSec').hidden = !episodes.length;
  }

  function setStatus(text, btnLabel) {
    $('status').hidden = !text;
    $('statusText').textContent = text || '';
    $('refresh').hidden = $('recordInstead').hidden = !btnLabel;
    if (btnLabel) $('refreshWord').textContent = btnLabel;
    cord.settle();
  }

  async function load() {
    const btn = $('refresh'), hadFocus = document.activeElement === btn;
    btn.disabled = true;
    $('statusText').textContent = 'Loading stories.';
    let list;
    try {
      const r = await fetch('/api/episodes', { headers: { Accept: 'application/json' } });
      if (!r.ok) throw 0;
      list = await r.json();
      if (!Array.isArray(list)) throw 0;
    } catch {
      btn.disabled = false;
      setStatus('The stories couldn\u2019t be loaded.', 'Try again');
      return;
    }
    btn.disabled = false;
    episodes = list.filter(e => e && e.id != null);
    renderEpisodes();
    if (!episodes.length) {
      setStatus('No stories yet.', 'Check again');
      return;
    }
    setStatus('');
    if (!src) selectEpisode(episodes[0]);
    if (hadFocus) $('play').focus();
  }

  // ---------- owner-approved samples ----------
  let pendingSample;
  window.addEventListener('pagehide', () => pendingSample?.abort());

  async function playSample(s, mode, report, btn) {
    pendingSample?.abort();
    const controller = pendingSample = new AbortController();
    const live = mode === 'live';
    const params = { sample_memo_id: s.id, mode };
    if (!live) params.saved_id = s.saved_id;
    btn.disabled = true;
    report(live ? 'Making a new edit…' : 'Fetching the saved edit.');
    try {
      const r = await fetch('/api/demo/weave-sample', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(params),
      });
      if (!r.ok) throw r.status;
      const j = await r.json();
      if (controller.signal.aborted) return;
      if (!j?.audio_url || j.cached !== !live) throw 0;
      report('');
      const label = live ? 'New edit' : 'Saved edit';
      setSource({
        sample: s, title: j.title || s.label || label,
        meta: [label, fmtD(s.date), j.duration_s ? fmtT(j.duration_s) : ''].filter(Boolean).join('  /  '),
        audio_url: j.audio_url, delete_url: j.delete_url, duration_s: j.duration_s, cut_map: j.cut_map,
      });
      play();
    } catch (e) {
      if (controller.signal.aborted) return;
      if (live) {
        report(s.saved_id ? 'A new edit can’t be made right now. Play the saved one.' : 'A new edit can’t be made right now. Choose a story.');
      } else {
        report(e === 404 ? 'This edit is no longer available. Choose a story.' : 'The saved edit couldn’t be loaded. Try again.');
      }
    } finally {
      if (controller.signal.aborted) report('');
      if (pendingSample === controller) pendingSample = null;
      btn.disabled = false;
    }
  }

  async function loadSamples() {
    let list;
    try {
      const r = await fetch('/api/demo/samples', { headers: { Accept: 'application/json' } });
      if (!r.ok) return;
      list = await r.json();
    } catch { return; }
    if (!Array.isArray(list)) return;
    const ul = $('saved');
    ul.replaceChildren();
    for (const s of list) {
      if (!s?.id || !Array.isArray(s.actions)) continue;
      const li = el('li'), name = el('span', 'name', s.label || 'Voice note');
      name.append(el('span', 'when', fmtD(s.date)));
      const msg = el('p', 'msg');
      msg.setAttribute('role', 'status');
      li.append(name);
      for (const mode of ['saved', 'live']) {
        if (!s.actions.includes(mode) || (mode === 'saved' && !s.saved_id)) continue;
        const btn = el('button', '', mode === 'live' ? 'Weave a new edit' : 'Play saved edit');
        btn.onclick = () => playSample(s, mode, text => { msg.textContent = text; }, btn);
        li.append(btn);
      }
      if (li.childElementCount === 1) continue;
      li.append(msg);
      ul.append(li);
    }
    if (list.some(s => s.actions?.includes('live'))) {
      $('savedSec').querySelector('h2').textContent = 'Sample edits';
      document.querySelector('.privacy-copy').append(el('p', '', 'Weaving a new edit sends owner-approved transcript passages to Claude. Playing a saved edit sends nothing to Claude.'));
    }
    $('savedSec').hidden = !ul.childElementCount;
  }

  async function loadTools() {
    const r = await fetch('/api/demo/ask/prompts');
    if (!r.ok) return;
    const {available, prompts, details, drill_episode} = await r.json();
    $('drillSec').hidden = !drill_episode;
    const original = episodes.find(ep => ep.id === drill_episode);
    if (original) {
      const hear = el('button', '', 'Play original');
      hear.onclick = () => { pendingSample?.abort(); selectEpisode(original); play(); };
      $('drill').before(hear, ' ');
    }
    if (!available) return;
    $('askSec').hidden = false;
    for (const [name, info] of Object.entries(details)) {
      $('services').append(el('p', '', name + ' — ' + info));
    }
    for (const prompt of prompts) {
      const b = el('button', '', prompt);
      b.onclick = () => { $('question').value = prompt; $('question').focus(); };
      $('suggestions').append(b);
    }
  }

  $('askForm').onsubmit = async event => {
    event.preventDefault();
    const question = $('question').value.trim();
    if (!$('agreeAsk').checked || !question) return;
    if (src?.answer) clearAnswer();
    pendingSample?.abort();
    const request = pendingSample = new AbortController();
    const status = $('askStatus'), consent = $('agreeAsk').value;
    $('askSubmit').disabled = true;
    $('agreeAsk').checked = false;
    $('question').value = '';
    status.textContent = 'Looking through approved passages…';
    try {
      const result = await fetch('/api/demo/ask', {method:'POST', signal:request.signal,
        headers:{'Content-Type':'application/json','X-Spool-Consent':consent},
        body:JSON.stringify({question,consent})});
      const data = await result.json();
      if (request.signal.aborted) return;
      if (!result.ok || data.not_on_tape) {
        status.textContent = data.detail || 'No answer available.';
        return;
      }
      setSource({...data, sample:true, answer:true, meta:data.date_range});
      status.textContent = 'Listen above. This answer expires in five minutes.';
      answerExpiry = setTimeout(() => {
        clearAnswer();
        status.textContent = 'This answer expired.';
      }, 300000);
      $('play').focus();
      play();
    } catch {
      status.textContent = request.signal.aborted ? '' : 'Search unavailable. Try again later.';
    } finally { $('askSubmit').disabled = false; }
  };
  function clearAnswer() {
    clearTimeout(answerExpiry);
    pendingSample?.abort();
    if (episodes.length) selectEpisode(episodes[0]);
    else {
      if (src?.delete_url) fetch(src.delete_url, {method:'DELETE'}).catch(() => {});
      src = queue = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
      for (const id of ['title', 'meta', 'measure']) $(id).replaceChildren();
      $('transcript').replaceChildren();
      cuts = lineEls = [];
      $('now').hidden = $('controls').hidden = $('transcriptSec').hidden = $('clearAsk').hidden = true;
      document.body.classList.remove('has-deck');
      lift();
      setStatus('No stories yet.', 'Check again');
    }
    $('askStatus').textContent = '';
  }
  $('clearAsk').onclick = () => {
    clearAnswer();
    $('question').focus();
  };
  window.addEventListener('pagehide', () => {
    $('question').value = '';
    $('agreeAsk').checked = false;
    if (src?.answer) clearAnswer();
  });

  const masked = $('masked');
  $('drill').onclick = async () => {
    const status = $('drillStatus');
    $('drill').disabled = true;
    masked.pause();
    masked.hidden = true;
    if (masked.src) URL.revokeObjectURL(masked.src);
    status.textContent = 'Hiding one word…';
    try {
      const r = await fetch('/api/demo/darkroom-drill', {method:'POST',
        headers:{'Content-Type':'application/json'},body:'{}'});
      const data = await r.json();
      if (!r.ok) { status.textContent = data.detail || 'This isn’t available right now.'; return; }
      const bytes = Uint8Array.from(atob(data.audio_base64), c => c.charCodeAt(0));
      masked.src = URL.createObjectURL(new Blob([bytes], {type:'audio/mpeg'}));
      masked.hidden = false;
      const {connections,cutter_ms} = data.proof;
      status.textContent = `One word hidden at ${data.cut_map[0].redacted[0].start_s.toFixed(2)} s, in ${cutter_ms} ms. The cutter had ${connections} connectors and no DNS.`;
      masked.play().catch(() => {});
    } catch { status.textContent = 'This isn’t available right now.'; }
    finally { $('drill').disabled = false; }
  };
  audio.addEventListener('play', () => masked.pause());
  masked.onplay = () => audio.pause();

  // ---------- wiring ----------
  $('play').onclick = () => { if (audio.paused) play(); else audio.pause(); };
  $('back').onclick = () => seekTo(audio.currentTime - 15);
  $('fwd').onclick = () => seekTo(audio.currentTime + 30);
  seek.oninput = () => seekTo(Number(seek.value));
  $('speed').onchange = e => { audio.defaultPlaybackRate = audio.playbackRate = Number(e.target.value); };
  $('refresh').onclick = load;

  function reflect() {
    const on = !audio.paused && !audio.ended;
    $('play').dataset.state = on ? 'playing' : 'paused';
    $('playWord').textContent = on ? 'Pause' : 'Play';
    if (!on) stopTimer();
  }
  function stopTimer() { clearInterval(timer); }
  audio.addEventListener('play', reflect);
  audio.addEventListener('pause', reflect);
  audio.addEventListener('ended', () => { queue = null; reflect(); tick(); });
  audio.addEventListener('playing', () => {
    setNotice('');
    clearInterval(timer);
    timer = setInterval(tick, 80);
  });
  audio.addEventListener('waiting', stopTimer);
  for (const ev of ['timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.addEventListener(ev, tick);
  audio.addEventListener('error', () => {
    if (!src || !src.audio_url) return;
    queue = null;
    reflect();
    if (src.sample) {
      const s = src.sample;
      if (s.saved_id) {
        setNotice('This playback link is unavailable.', 'Play saved edit',
          () => playSample(s, 'saved', text => setNotice(text), $('noticeBtn')));
      } else {
        setNotice('This playback link is unavailable. Choose a story.');
      }
    } else {
      setNotice('The audio couldn\u2019t be loaded.', 'Try again', () => {
        const t = lastT;
        setNotice('');
        audio.load();
        if (t) audio.currentTime = t;
      });
    }
  });

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('seekbackward', () => seekTo(audio.currentTime - 15));
      navigator.mediaSession.setActionHandler('seekforward', () => seekTo(audio.currentTime + 30));
    } catch { /* handler not supported */ }
  }

  // The episode's own loudness runs along the thread, and the spool fills as it plays.
  const cord = winding($('capture'), () => $('controls').hidden ? $('refresh') : $('play'), {
    low: true, live: () => !audio.paused && !audio.ended, turns: () => src && dur() ? audio.currentTime / dur() : 0,
    angle: () => $('controls').hidden ? -1.15 : .5});
  window.spoolCoast.toggle($('motion'));
  const drawCord = cord.scene.onframe;
  cord.scene.onframe = t => {
    if (!audio.paused) cord.push(Math.sqrt(levelAt(audio.currentTime)) * 1.05);
    drawCord(t);
  };
  // With a story open the camera looks up, so the words lie on the sky.
  function lift() { cord.scene.look(document.body.classList.contains('has-deck') ? $('capture').clientHeight * .36 : 0, true); }
  addEventListener('resize', () => { drawTape(); lift(); });
  new MutationObserver(drawTape).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

  load().then(loadTools).catch(() => {});
  loadSamples();
})();
