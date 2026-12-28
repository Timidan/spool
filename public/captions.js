'use strict';
// Near-live captions. Takes sound the recorder has already kept, sends it a few seconds at a time and returns
// phrases with their place in the recording. Nothing here can stop or change a recording.
window.spoolCaptions = (() => {
  const endpoint = '/api/captions', notice = 'deepgram-captions-v1';
  const RATE = 16000, FRAME = 320, LEAST = 1.6*RATE, MOST = 4*RATE, WAITING = 15*RATE, SILENT = 250;

  async function check(signal) {
    const response = await fetch(endpoint, {signal, credentials:'same-origin', cache:'no-store', redirect:'error'});
    if (!response.ok) throw new Error();
    return response.json();
  }

  // Each piece is transcribed alone, so one that starts mid-sentence comes back with a capital and one that ends
  // mid-sentence with a full stop. Only these words are safe to put back in lower case.
  const small = new Set(('a an and are as at be because been but by can could did do does for from had has have he her '
    + 'him his how if in into is it its just like my no not of off on or our out over she so some that the their them then '
    + 'there they this to up us was we were what when where which who will with would you your').split(' '));
  // Adds words to the phrases already there. `join` is the last phrase when it may still grow.
  function phrases(words, join) {
    const out = [];
    let row = join && words.length && words[0].start-join.end_s < .35 && !/[?!…]$/.test(join.text) ? join : null, count = row ? 9 : 0;
    if (row) {
      const first = words[0].word;
      row.text = row.text.replace(/\.$/,'');
      if (small.has(first.toLowerCase().replace(/[^a-z]/g,''))) words[0].word = first[0].toLowerCase()+first.slice(1);
    }
    for (const {word,start,end} of words) {
      const said = row?.text.at(-1);
      if (row && (/[.?!…]/.test(said) || start-row.end_s > .7 || (count > 22 && said === ','))) row = null;
      if (!row) { out.push(row = {start_s:start, end_s:end, text:word}); count = 1; }
      else { row.text += ' '+word; row.end_s = end; count++; }
    }
    return out;
  }

  // One recording's captions. `onWords(words, from, to)` and `onGap(from, to)` get seconds; `onStop(why)` means no more will come.
  function listen({language, onWords, onGap, onStop}) {
    const held = new Int16Array(MOST), requests = new AbortController(), queue = [], sent = [];
    let used = 0, start = 0, frames = [], floor = 300, sum = 0, count = 0, read = 0, made = 0, last = 0;
    let over = false, ending = false, misses = 0, waits = 0, wake, tail;

    function push(chunk, rate) {
      if (over || ending) return;
      const step = rate/RATE;
      for (const value of chunk) {
        sum += value; count++; read++;
        while (read >= (made+1)*step) {
          last = count ? sum/count : last; sum = count = 0; made++;
          held[used++] = last;
          if (used % FRAME === 0) weigh();
        }
      }
    }
    // Cut in a pause when there is one, otherwise at the quietest moment before five seconds.
    function weigh() {
      let peak = 0;
      for (let i = used-FRAME; i < used; i++) peak = Math.max(peak,Math.abs(held[i]));
      frames.push(peak);
      floor = Math.min(peak+20,floor*1.004);
      if (used < LEAST) return;
      if (frames.slice(-12).every(level => level < Math.max(SILENT,floor*2.4))) return cut(frames.length);
      if (used < MOST) return;
      let best = frames.length, least = Infinity;
      for (let i = LEAST/FRAME; i < frames.length-3; i++) {
        const level = frames[i]+frames[i+1]+frames[i+2]+frames[i+3];
        if (level < least) { least = level; best = i+2; }
      }
      cut(best);
    }
    function cut(at) {
      const size = Math.min(used,at*FRAME), loud = Math.max(0,...frames.slice(0,at));
      queue.push({from:start, size, pcm:held.slice(0,size), loud});
      held.copyWithin(0,size,used);
      used -= size; start += size; frames = frames.slice(at);
      // A slow connection falls behind. Skip ahead instead of trailing further and further. What is skipped keeps its turn, so the words stay in order.
      const full = queue.filter(piece => piece.pcm);
      while (full.length > 1 && full.reduce((n,piece) => n+piece.size,0) > WAITING) full.shift().pcm = null;
      pass();
      wake?.();
    }
    const miss = piece => onGap(piece.from/RATE,(piece.from+piece.size)/RATE);

    async function send(piece) {
      const request = new AbortController(), stop = () => request.abort(), late = setTimeout(stop,15000);
      requests.signal.addEventListener('abort',stop);
      try {
        const response = await fetch(endpoint, {method:'POST', signal:request.signal, body:piece.pcm, credentials:'same-origin',
          cache:'no-store', redirect:'error', headers:{'Content-Type':'application/octet-stream', 'X-Spool-Sample-Rate':String(RATE),
            'X-Spool-Language':language, 'X-Spool-Permission':'yes', 'X-Spool-Consent':notice}});
        if (!response.ok) return {status:response.status, retry:Number(response.headers.get('Retry-After'))};
        const {words} = await response.json();
        if (!Array.isArray(words)) return {status:0};
        return {words:words.filter(w => typeof w?.word === 'string' && w.word && Number.isFinite(w.start) && Number.isFinite(w.end))};
      } catch { return {status:0}; }
      finally { clearTimeout(late); requests.signal.removeEventListener('abort',stop); }
    }
    // Up to three pieces travel at once, so a slow reply doesn't hold up the next. Their words are still shown in order.
    function pass() {
      while (!over && queue.length && sent.length < 3) {
        const piece = queue.shift();
        sent.push({piece, reply:piece.pcm && piece.loud >= SILENT ? send(piece) : null});   // nothing said, so nothing is sent
      }
    }
    async function run() {
      while (!over) {
        pass();
        if (!sent.length) { if (ending) break; await new Promise(done => { wake = done; }); continue; }
        const {piece} = sent[0], from = piece.from/RATE, to = (piece.from+piece.size)/RATE, reply = await sent[0].reply;
        if (over) return;
        if (!reply) {
          if (piece.pcm) onWords([],from,to); else miss(piece);
        } else if (reply.words) {
          misses = waits = 0;
          const words = reply.words.map(w => ({word:w.word, start:from+w.start, end:from+w.end})), plain = w => w.word.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
          // A word that was cut in two can come back from both sides.
          if (tail && words.length && words[0].start-tail.end < .3 && plain(words[0]) === plain(tail)) words.shift();
          tail = words.at(-1) || tail;
          onWords(words,from,to);
        } else if (reply.status === 429 && ++waits < 6) {
          // Turned away before anything was read or charged, so the same piece may go again after the wait.
          await new Promise(done => setTimeout(done,1000*Math.min(10,Math.max(1,reply.retry || 2))));
          if (!over) sent[0].reply = send(piece);
          continue;
        } else {
          miss(piece);
          if (reply.status === 400) return quit('notice');
          if (!navigator.onLine) return quit('offline');
          if (++misses > 1 || reply.status === 429) return quit('failed');
        }
        sent.shift();
      }
      if (!over) { over = true; onStop('done'); }
    }
    function quit(why) {
      if (over) return;
      over = true;
      requests.abort(); queue.length = sent.length = 0; wake?.();
      onStop(why);
    }
    run();
    return {push, stop:() => quit('off'),
      // The recording has ended: send what is left and let the last words arrive.
      end() {
        if (over || ending) return;
        ending = true;
        if (used > RATE*.25) { if (used % FRAME) frames.push(SILENT); cut(frames.length); }
        wake?.();
      }};
  }

  // ---- the page being written. Sound that has no words yet is thread; when its words arrive they leave the thread
  // and become ink. One note per recording, so late words still reach the recording they belong to.
  function page(app) {
    const {$, node, device, reduced} = app, {fresh, sample} = window.spoolThread;
    const button = $('captions'), written = $('written'), canvas = $('unwritten'), sheet = $('captionSheet'), language = $('captionLanguage');
    const LINE = 6.5, now = () => performance.now();
    let on = false, note, frame;

    for (const [code,name] of Object.entries(app.languages)) language.add(new Option(name,code));
    // Each short piece is heard alone, so guessing its language goes wrong. Start from the one this device uses.
    const own = navigator.languages.map(tag => tag.slice(0,2).toLowerCase()).find(code => code in app.languages) || 'auto';
    try { language.value = localStorage.getItem('spool-spoken') || own; } catch {}
    if (!language.value) language.value = own;
    function speak(code) {
      language.value = code;
      try { localStorage.setItem('spool-spoken',code); } catch {}
    }
    function label(text) {
      button.lastElementChild.textContent = text || (on ? 'Captions on' : 'Captions');
      button.setAttribute('aria-pressed',String(on));
    }
    const say = text => { $('liveState').textContent = text; };

    async function ask() {
      if (button.disabled) return;
      button.disabled = true;
      label('Checking…');
      let problem = 'Spool couldn’t be reached. Recording works as usual.';
      try {
        if (!navigator.onLine) { problem = 'Captions need a connection. Recording works as usual.'; throw new Error(); }
        const {available, notice:version, details} = await check(AbortSignal.timeout(8000));
        if (!available) { problem = 'Captions aren’t available right now. Recording works as usual.'; throw new Error(); }
        if (version !== notice) { problem = 'The caption notice has changed. Close and reopen Spool to read it. Recording works as usual.'; throw new Error(); }
        if (!Object.keys(details || {}).length) throw new Error();
        app.list($('captionDetails'),details);
        problem = '';
      } catch {}
      button.disabled = false;
      label('');
      $('captionTerms').hidden = $('captionYes').hidden = !!problem;
      $('captionNote').textContent = problem;
      $('captionNo').textContent = problem ? 'Close' : 'Not now';
      sheet.returnValue = '';
      sheet.showModal();
      sheet.scrollTop = 0;
    }
    sheet.onclose = () => {
      if (sheet.returnValue !== 'yes' || $('captionYes').hidden || document.hidden) return;
      on = true;
      label();
      speak(language.value);
      if (note?.running) open();
    };
    function off() {
      on = false;
      label();
      note?.session?.stop();
    }
    button.onclick = () => on ? off() : ask();
    // Permission lasts while Spool is on screen. What was already recorded still gets its last words.
    document.addEventListener('visibilitychange',() => { if (document.hidden && on) { on = false; label(); } });

    // ---- one recording
    function open() {
      const mine = note, from = mine.taped;
      if (!mine.words) {
        const host = node('div','','words');
        written.replaceChildren(host,node('p','Start talking.','waiting'));
        mine.words = window.spoolWords.create(host,{onedit:() => { mine.edited = true; keep(mine); }});
        mine.words.edit(true);
        mine.origin = mine.eaten = mine.done = from;
      }
      if (from-mine.heard > .3) missing(mine,mine.heard,from);
      mine.heard = from;
      say('');
      app.show('live');
      const session = mine.session = listen({language:language.value,
        onWords:(words,a,b) => write(mine,words.map(w => ({word:w.word, start:from+w.start, end:from+w.end})),from+b),
        onGap:(a,b) => {
          if (left(mine)) return app.append(mine.id,[{start_s:round(from+a), end_s:round(from+b), text:'', gap:true}],from+b);
          missing(mine,from+a,from+b); mine.heard = from+b; arrive(mine,[],from+b); keep(mine);
        },
        onStop:why => {
          if (mine.session !== session) return;
          mine.session = null;
          if (why === 'done') return;
          if (note === mine) { on = false; label(); }
          if (mine.running) say({off:'Captions are off. The recording continues.', offline:'You’re offline, so captions stopped. The recording continues.',
            notice:'The caption notice has changed, so captions stopped. The recording continues.'}[why] || 'Captions stopped. The recording continues.');
        }});
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    }
    const round = n => Math.round(n*100)/100, tidy = part => ({...part, start_s:round(part.start_s), end_s:round(part.end_s)});
    const left = mine => note !== mine || app.view() !== 'live';
    function missing(mine,a,b) { mine.words.add([{start_s:round(a), end_s:round(b), text:'', gap:true}]); }
    function write(mine,words,to) {
      if (left(mine)) return app.append(mine.id,phrases(words).map(tidy),to);
      const last = mine.words.parts.at(-1), grows = last && !last.data.gap && !last.touched && last.el !== document.activeElement;
      const was = grows ? last.data.text : '', more = phrases(words,grows ? last.data : null), batch = [];
      if (grows && last.data.text !== was) {
        mine.settle?.();
        last.el.textContent = last.data.text;
        last.data.end_s = round(last.data.end_s);
        batch.push({el:last.el, skip:was.replace(/\.$/,'').length, a:words[0].start, b:last.data.end_s});
      }
      for (const {el,data} of mine.words.add(more.map(tidy))) batch.push({el, skip:0, a:data.start_s, b:data.end_s});
      mine.heard = to;
      if (batch.length) written.querySelector('.waiting')?.remove();
      arrive(mine,batch,to);
      keep(mine);
    }
    // Each word leaves the thread where it was said and flies to its place on the page.
    function arrive(mine,batch,to) {
      mine.settle?.();
      mine.done = to;
      if (!batch.length || document.hidden || reduced.matches || !app.moving()) { mine.eaten = to; return; }
      const line = canvas.getBoundingClientRect(), words = [];
      for (const {el,skip,a,b} of batch) {
        const text = el.textContent, pieces = text.slice(skip).split(/(\s+)/).filter(Boolean), count = pieces.filter(s => s.trim()).length;
        let i = 0;
        el.replaceChildren(text.slice(0,skip),...pieces.map(s => {
          if (!s.trim()) return s;
          const word = node('span',s,'fresh');
          words.push({word, start:a+(b-a)*i++/count});
          return word;
        }));
      }
      follow(mine);
      const pace = Math.min(75,1700/words.length), scale = pps(mine);
      mine.flight = words.map(({word,start},i) => {
        const box = word.getBoundingClientRect(), x = line.left+Math.min(line.width,(start-mine.origin)*scale)-box.left, y = canvas.getBoundingClientRect().top+line.height/2-box.top-box.height/2;
        const move = word.animate([{transform:`translate(${x}px,${y}px) scale(.7,.24)`, color:'var(--voice)', opacity:0},
          {color:'var(--voice)', opacity:1, offset:.3}, {transform:'none', color:'var(--ink)', opacity:1}],
          {duration:470, delay:i*pace, easing:'cubic-bezier(.3,.1,.2,1)', fill:'backwards'});
        return {move, start, at:now()+i*pace};
      });
      mine.settle = () => {
        mine.settle = null; mine.flight = null;
        for (const {el} of batch) if (!el.contains(document.activeElement)) el.textContent = el.textContent;
        mine.eaten = mine.done;
      };
      const settle = mine.settle;
      Promise.all(mine.flight.map(({move}) => move.finished)).then(() => { if (mine.settle === settle) settle(); },() => {});
    }
    // A tap on a word that is still landing puts it down first, so the cursor goes where the finger was.
    written.addEventListener('pointerdown',event => { if (event.target.closest('.fresh')) note?.settle?.(); },true);

    // Keep the end of the page in view, unless someone is correcting or reading further up.
    function follow(mine) {
      const page = $('live');
      if (mine.words.busy() || page.scrollHeight-page.scrollTop-page.clientHeight > 260) return;
      page.scrollTo({top:page.scrollHeight, behavior:reduced.matches ? 'instant' : 'smooth'});
    }
    const pps = mine => Math.min(46,(canvas.clientWidth-6)/Math.max(1,live(mine)-mine.origin));
    const live = mine => mine.running ? mine.taped+Math.min(mine.slot,(now()-mine.beat)/1000) : mine.taped;
    function draw() {
      const mine = note;
      if (!mine?.words || app.view() !== 'live') return;
      frame = requestAnimationFrame(draw);
      if (mine.flight) { const gone = mine.flight.findLast(word => word.at <= now()); if (gone) mine.eaten = Math.max(mine.eaten,gone.start); }
      else mine.origin += (mine.eaten-mine.origin)*(reduced.matches ? 1 : .16);
      const pen = fresh(canvas), waiting = mine.session || mine.done < mine.taped-.05;
      mine.shown = (mine.shown ?? 0)+((mine.session ? 1 : 0)-(mine.shown ?? 0))*.12;
      if (!waiting && mine.shown < .02) return;
      const scale = pps(mine), end = live(mine), mid = canvas.clientHeight/2, x = t => 2+(t-mine.origin)*scale, step = LINE/46;
      pen.strokeStyle = getComputedStyle(canvas).color; pen.lineWidth = 2.8; pen.lineCap = pen.lineJoin = 'round'; pen.globalAlpha = mine.shown;
      // Peaks stand at fixed moments, so the thread is drawn out by the voice instead of swimming.
      let k = Math.ceil(mine.eaten/step), px = x(mine.eaten), py = mid;
      pen.beginPath(); pen.moveTo(px,py);
      for (;; k++) {
        const t = k*step, tip = t >= end, level = tip ? 0 : sample(mine.levels,t/mine.slot/Math.max(1,mine.levels.length-1));
        const nx = x(Math.min(t,end)), ny = mid+(k%2 ? 1 : -1)*level*mid*.86, bend = (px+nx)/2;
        pen.bezierCurveTo(bend,py,bend,ny,nx,ny);
        px = nx; py = ny;
        if (tip) break;
      }
      pen.stroke();
    }

    async function store(mine) {
      const id = mine.id || (mine.running && device.recording()?.id);
      if (!id) return;
      const fields = {segments:mine.words.segments().map(part => ({...part})), transcript:mine.words.text(), heard:mine.heard};
      if (mine.edited) fields.edited = true;
      try { await device.update(id,fields); if (!mine.running) await app.renew(id); }
      catch { if (!mine.running) app.unsaved(fields.transcript); }   // before the first checkpoint there is nothing to add words to
    }
    const keep = mine => app.later(mine,() => store(mine));

    return {
      on:() => on, language:() => language.value, speak, off,
      begin() { note = {levels:[], slot:.064, taped:0, heard:0, beat:now(), running:true}; if (on) { open(); fetch('/health',{cache:'no-store'}).catch(() => {}); } },   // wakes the server before the first words
      sound(chunk,rate,level) {
        if (!note?.running) return;
        note.slot = chunk.length/rate || note.slot; note.taped += chunk.length/rate; note.beat = now();
        note.levels.push(Math.min(1,Math.sqrt(level)*1.15));
        note.session?.push(chunk,rate);
      },
      // The recording is over. Resolves when its last words are on the page, or after a short wait.
      async finish(meta) {
        const mine = note;
        if (!mine) return;
        mine.running = false;
        mine.id = meta?.id;
        if (!mine.words) return;
        say('');
        mine.session?.end();
        const from = now();
        while ((mine.session || mine.flight) && now()-from < 3200 && note === mine) await new Promise(done => setTimeout(done,60));
        if (mine.id) await store(mine);
        else if (mine.words.text()) app.unsaved(mine.words.text());
      },
      id:() => note?.id, correcting:() => !!note?.words?.busy()};
  }
  return {check, listen, phrases, notice, page};
})();
