'use strict';
const $ = id => document.getElementById(id);
const hosted = document.body.dataset.mode === 'hosted';
const englishOnly = document.body.hasAttribute('data-english-only');
const language = $('language');
if (englishOnly) language.querySelector('[value="auto"]').remove();
if (!hosted) language.add(new Option('Other · audio only', 'none'));
const captions = code => !hosted && code !== 'none' && (!englishOnly || code === 'en');
const languageName = code => language.querySelector('option[value="' + code + '"]').textContent;
const visitor = hosted || location.pathname === '/try';
const maxClips = visitor ? 2 : 3;
const seconds = visitor ? 15 : 90;
const totalTime = visitor ? ' / 0:15' : ' / 1:30';
const clips = [];
const audio = $('player');
function statusText(message) {
  const anchor = clips.length ? $('make') : $('limits');
  anchor.before($('progress'));
  $('progress').textContent = message;
}
let take, pending, url, stopAt, expires, deadline;
let passages = [];

document.title = (visitor ? 'Try Spool' : 'Studio') + ' · Spool';
$('studioNav').hidden = hosted;
if (!hosted) $('listenNav').href = 'http://127.0.0.1:8080/';
$(visitor ? 'tryNav' : 'studioNav').setAttribute('aria-current','page');
$('mode').textContent = hosted ? 'Clips stay in this tab until you send them. Hiding the tab clears both clips.'
  : visitor ? 'Only on this computer. Hiding the tab clears both clips.' : 'Audio and transcripts stay on this computer.';
$('summary').textContent = hosted
  ? 'Clips stay in this tab until you choose to send them. Hiding this tab clears both clips.'
  : 'When captions are available, Whisper transcribes on this computer. Cloud editing is off.';
$('handling').textContent = hosted
  ? 'Review both clips before choosing Send for editing. Spool on Fly sends them to Deepgram with model improvement off before masking detected numbers and addresses. Masking can miss details. Deepgram says it discards audio and text after responding. Usage logs remain available for 90 days and summaries longer. Only this tab can play your edit. Spool discards content after processing and keeps a random reference, edit type, time, duration and outcome. Nothing goes to Box, Pinecone or the public feed.'
  : 'Your audio, transcript corrections and masking terms go only to Studio on this computer. Nothing goes to Fly, Deepgram, Claude, Box or Pinecone. Spool keeps no archive.';
$('expiry').textContent = visitor
  ? 'Clips and results clear five minutes after you start recording, when you hide this tab or when you press Clear.'
  : 'Save each original WAV to keep it. Clear removes takes and text from this tab. Five minutes after a preview, the takes, corrections and preview clear together, including on return from suspension. Files you saved stay on your device.';
if (visitor) {
  $('heading').textContent = 'Record two clips.';
  $('intro').textContent = 'Say what you thought at first. Then record what changed.';
}
$('limits').textContent = visitor ? '15 seconds per clip' : 'Up to 3 clips · 90 seconds and 12 MB each';
const initialHeading = $('heading').textContent;
const intro = $('intro').textContent;
if (visitor) $('review').textContent = 'Listen back. Remove a clip to record it again.';
$('save').hidden = visitor;
if (hosted) {
  $('retention').hidden = false;
  for (const source of document.querySelectorAll('.privacy-copy p')) {
    const line = source.cloneNode(true);
    line.removeAttribute('id');
    $('recordingNotice').append(line);
  }
  $('make').textContent = 'Send for editing';
  $('resultTitle').textContent = 'Your edit';
}

function ready() {
  const full = clips.length === maxClips;
  const recording = Boolean(take);
  const processing = Boolean(pending || clips.some(c => c.loading));
  document.body.classList.toggle('has-clips', clips.length > 0 && !recording);
  document.body.classList.toggle('recording', recording);
  $('heading').textContent = recording ? (take.node ? 'Recording clip ' + (clips.length+1) : 'Opening microphone…')
    : clips.length ? (clips.length === 1 ? 'Review your clip' : 'Review your clips') : initialHeading;
  $('importText').textContent = clips.length ? 'Add files' : 'Add audio files';
  $('recordingNotice').hidden = !hosted || recording || clips.length > 0;
  $('languageRow').hidden = full || recording;
  language.disabled = processing || recording;
  const note = $('languageNote');
  if (!visitor) $('intro').textContent = captions(language.value) ? intro
    : 'Record your voice notes and play them back together in the order they happened.';
  note.hidden = full || recording;
  if (!hosted && !captions(language.value)) {
    note.textContent = language.value === 'none' ? 'Audio only. You can still record and replay this take.'
      : 'Audio only until multilingual Whisper is installed on this computer.';
  } else if (language.value === 'auto') {
    note.textContent = hosted ? 'For Yorùbá or Hausa, select the language directly.' : '';
  } else note.textContent = '';
  if (!note.textContent) note.hidden = true;
  $('permit').disabled = recording || Boolean(pending);
  for (const clip of clips) {
    if (clip.transcribe) clip.transcribe.disabled = processing || !$('permit').checked;
    if (clip.words) clip.text.readOnly = Boolean(pending);
  }
  $('record').hidden = full;
  $('record').disabled = recording ? !take.node || take.stopping : !$('permit').checked || processing;
  $('recordText').textContent = recording ? (take.node ? 'Stop' : 'Opening mic…')
    : visitor ? 'Record clip ' + (clips.length + 1) : clips.length ? 'Record next' : 'Record';
  $('clock').hidden = !take?.node;
  $('import').hidden = visitor || full || recording;
  $('import').disabled = processing;
  $('clear').hidden = !recording && !clips.length;
  $('chosen').hidden = !clips.length || recording;
  if (!visitor) $('review').textContent = 'Check the times (Lagos).'
    + (clips.some(c => c.words) ? ' Edits change the transcript and search. Your voice stays the same.' : '')
    + (clips.some(c => c.recorded) ? ' Save originals before clearing or leaving this tab.' : '');
  $('cloud').hidden = !hosted || !full;
  $('consent').disabled = Boolean(pending);
  const canMask = clips.every(c => captions(c.code));
  $('previewOptions').hidden = hosted || (visitor && !full);
  $('lensRow').hidden = visitor || !clips.length;
  $('storyOptions').hidden = $('lensRow').hidden || $('lens').value !== 'story';
  $('storyOptions').disabled = processing;
  $('coverageRow').hidden = clips.length < 2;
  $('storyHint').hidden = $('storyOptions').hidden;
  $('lens').disabled = processing;
  $('mask').disabled = processing || (!canMask && !$('mask').checked);
  $('terms').hidden = !$('mask').checked;
  $('names').disabled = processing || !$('mask').checked;
  $('maskUnavailable').hidden = canMask;
  $('maskUnavailable').textContent = canMask ? '' : 'Masking needs captions for every take.';
  $('make').hidden = visitor && !full;
  $('make').disabled = processing || recording || !clips.length || !$('form').checkValidity()
    || (visitor && !full) || (hosted && !$('consent').checked) || (!canMask && $('mask').checked);
}

function discard() {
  pending?.abort();
  pending = null;
  stopAt = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (url) URL.revokeObjectURL(url);
  url = null;
  $('save').removeAttribute('href');
  passages = [];
  delete audio.dataset.passage;
  $('lines').replaceChildren();
  $('editNote').textContent = '';
  $('askTape').hidden = true;
  $('question').value = $('answer').textContent = '';
  $('result').hidden = true;
  $('consent').checked = false;
  statusText('');
  if (!visitor) {
    clearTimeout(expires);
    deadline = null;
  }
}

function expire() {
  if (deadline) return;
  deadline = Date.now() + 300000;
  expires = setTimeout(reset, 300000);
}

function release(clip) {
  clip.controller?.abort();
  if (clip.audio.hasAttribute('data-tape')) window.spoolTape?.release();
  clip.audio.pause();
  clip.audio.removeAttribute('src');
  clip.audio.load();
  URL.revokeObjectURL(clip.url);
  clip.row.remove();
}

function reset() {
  discard();
  clearTimeout(expires);
  deadline = null;
  if (take) closeMic(take);
  clips.splice(0).forEach(release);
  $('form').reset();
  $('recordingNotice').open = true;
  ready();
}

function expired() {
  if (!deadline || Date.now() < deadline) return false;
  reset();
  return true;
}

function unavailable(message) {
  reset();
  statusText(message);
  const link = document.createElement('a');
  link.href = '/';
  link.textContent = 'Listen to published episodes';
  $('progress').append(' ', link);
}

// A suspended tab can receive input before its five-minute timer runs.
document.addEventListener('click', event => {
  if (event.target.closest('.clip-transport, #lines') && expired()) event.stopPropagation();
}, true);
document.addEventListener('play', expired, true);
$('clear').onclick = reset;
window.addEventListener('beforeunload', e => {
  if (take || clips.some(c => c.recorded)) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('pagehide', reset);
window.addEventListener('pageshow', e => { if (e.persisted) reset(); });
document.addEventListener('visibilitychange', () => {
  if ((visitor && document.hidden) || (deadline && Date.now() >= deadline)) reset();
  else if (take && document.hidden) stop();
});

function addClip(file, when, recorded = false, code = language.value) {
  const row = document.createElement('li');
  const label = document.createElement('label');
  label.textContent = visitor ? 'Clip ' + (clips.length + 1) + ' · ' + languageName(code)
    : recorded || code === 'auto' ? file.name : file.name + ' · ' + languageName(code);
  const date = document.createElement('input');
  date.type = 'datetime-local';
  date.required = true;
  date.value = when;
  date.oninput = () => { discard(); ready(); };
  if (!visitor) label.append(date);
  const player = document.createElement('audio');
  player.controls = true;
  player.preload = 'metadata';
  player.setAttribute('aria-label', 'Review ' + label.textContent);
  const text = document.createElement('p');
  const clip = {file, date, row, text, recorded, code, audio: player, url: URL.createObjectURL(file)};
  if (!hosted && !captions(code)) text.textContent = 'Audio only · no transcript';
  if (visitor) player.setAttribute('controlslist', 'nodownload');
  player.src = clip.url;
  const actions = document.createElement('div');
  actions.className = 'actions';
  if (!recorded && captions(code)) {
    const button = clip.transcribe = document.createElement('button');
    button.type = 'button';
    button.className = 'transcribe';
    button.textContent = 'Edit transcript';
    button.onclick = () => {
      if (!button.disabled) reviewTranscript(clip, {});
    };
    actions.append(button);
  }
  if (recorded && !visitor) {
    const save = document.createElement('a');
    save.download = file.name;
    save.href = clip.url;
    save.textContent = 'Save original WAV';
    actions.append(save);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Remove';
  remove.onclick = () => {
    discard();
    clips.splice(clips.indexOf(clip), 1);
    release(clip);
    if (visitor) clips.forEach((c,i) => { c.row.firstChild.textContent = 'Clip ' + (i+1) + ' · ' + languageName(c.code); });
    ready();
  };
  actions.append(remove);
  row.append(label, player, text, actions);
  $('tracks').append(row);
  clips.push(clip);
  return clip;
}

$('import').onclick = () => $('files').click();
$('files').onchange = () => {
  const files = [...$('files').files];
  $('files').value = '';
  if (visitor || take || pending || !files.length) return;
  if (files.length + clips.length > maxClips || files.some(f => !f.size || f.size > 12000000)) {
    return statusText('Choose up to three files in total, each between 1 byte and 12 MB.');
  }
  discard();
  $('permit').checked = false;
  for (const file of files) {
    const stamp = file.name.match(/^(\d{4})-?(\d\d)-?(\d\d)[ _T-](\d\d)[:-]?(\d\d)/);
    const tag = file.name.match(/ \[([a-z]{2})\]\.[^.]+$/)?.[1];
    const code = tag && language.querySelector('option[value="' + tag + '"]') ? tag : language.value;
    addClip(file, stamp ? stamp[1]+'-'+stamp[2]+'-'+stamp[3]+'T'+stamp[4]+':'+stamp[5] : '', false, code);
  }
  ready();
};
$('permit').onchange = () => { discard(); ready(); };
$('storyOptions').onchange = $('lens').onchange = $('mask').onchange = $('names').oninput = () => { discard(); ready(); };
language.onchange = ready;
$('consent').onchange = ready;

// PCM snapshots are standalone WAVs, so a delayed caption never blocks capture.
function wav(t, from = 0, to = t.used) {
  const header = new DataView(new ArrayBuffer(44));
  const put = (at, word) => [...word].forEach((c,i) => header.setUint8(at+i, c.charCodeAt(0)));
  const size = (to - from) * 2;
  put(0,'RIFF'); header.setUint32(4,36+size,true); put(8,'WAVEfmt ');
  header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
  header.setUint32(24,t.rate,true); header.setUint32(28,t.rate*2,true);
  header.setUint16(32,2,true); header.setUint16(34,16,true);
  put(36,'data'); header.setUint32(40,size,true);
  const tag = t.code === 'auto' || t.code === 'none' || (englishOnly && t.code === 'en') ? '' : ' [' + t.code + ']';
  return new File([header.buffer, t.pcm.subarray(from,to)], t.stamp.replaceAll(':','-')+tag+'.wav', {type:'audio/wav'});
}

// Find where the last manually edited snapshot ends in a revised recognition.
// Align words rather than character offsets so a correction can change length.
function continuation(previous, incoming) {
  const tokens = text => text.toLowerCase().split(/\s+/).filter(Boolean).map(w => w.replace(/\p{P}/gu, ''));
  const before = tokens(previous), after = tokens(incoming);
  let costs = after.map((_,i) => i);
  costs.push(after.length);
  for (const word of before) {
    const next = [costs[0]+1];
    for (const [i, other] of after.entries()) {
      next.push(Math.min(costs[i] + (word !== other), costs[i+1]+1, next[i]+1));
    }
    costs = next;
  }
  let end = Math.min(before.length, after.length);
  for (let i = 0; i < costs.length; i++) if (costs[i] < costs[end]) end = i;
  return incoming.split(/\s+/).slice(end).join(' ');
}

function bindWords(target, words) {
  const field = target.text;
  target.words = words;
  field.value = words.value || '';
  field.oninput = () => {
    // Leave the untouched suffix open to refinements from the next pass.
    words.value = field.value;
    const raw = (words.raw || '').split(' ');
    const edited = [...field.value.matchAll(/\S+/g)];
    let cut = field.value.length;
    while (edited.length && edited.at(-1)[0] === raw.at(-1)) {
      cut = edited.pop().index;
      raw.pop();
    }
    words.anchor = raw.join(' ');
    words.fixed = field.value.slice(0,cut);
    if (url) discard();
  };
  field.oncompositionstart = () => { words.composing = true; };
  field.oncompositionend = () => {
    words.composing = false;
    if (words.waiting) updateWords(target, words.waiting);
  };
}

function updateWords(target, raw) {
  const {words, text} = target;
  if (words.composing) { words.waiting = raw; return; }
  words.waiting = '';
  let value = raw;
  if (words.fixed !== undefined) {
    const tail = continuation(words.anchor, raw);
    value = words.fixed + (words.fixed && tail && !/\s$/.test(words.fixed) ? ' ' : '') + tail;
  }
  words.raw = raw;
  words.value = value;
  if (text.value === value) return;
  const {selectionStart, selectionEnd, selectionDirection, scrollTop} = text;
  text.value = value;
  if (document.activeElement === text) {
    text.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    text.scrollTop = scrollTop;
  } else if (target === take) text.scrollTop = text.scrollHeight;
}

async function caption(target, file, live, boundary = 0) {
  const body = new FormData();
  body.append('permission','yes');
  body.append('file',file,'memo');
  body.append('language',target.code);
  if (!live) body.append('final','yes');
  const ctrl = target.controller = new AbortController();
  try {
    const request = () => fetch('/api/local-caption', {method:'POST', body, signal:ctrl.signal,
      headers:{'X-Spool-Studio':'1'}, cache:'no-store'});
    let response = await request();
    // A cancelled draft may still be releasing its local worker.
    if (!live && response.status === 429) {
      await new Promise(resolve => setTimeout(resolve, 300));
      response = await request();
    }
    if (!response.ok) throw Error();
    const data = await response.json();
    if (ctrl.signal.aborted || (live && take !== target)) return;
    const raw = target.prefix ? target.prefix + ' ' + data.text : data.text;
    updateWords(target, raw);
    if (boundary) {
      target.offset = boundary;
      target.prefix = raw;
    }
    if (live) $('draftStatus').textContent = 'Edit as you speak';
    else target.note.textContent = 'Edit transcript';
  } catch {
    if (live && !ctrl.signal.aborted && take === target) {
      $('draftStatus').textContent = 'Missed an update. Still recording.';
    }
    if (!ctrl.signal.aborted && !live) target.note.textContent = target.text.value
      ? 'Final pass unavailable. Check the draft.' : 'No clear speech detected. Check the recording.';
  } finally {
    target.controller = null;
  }
}

async function reviewTranscript(clip, words) {
  discard();
  clip.loading = true;
  clip.transcribe?.remove();
  const field = $('draft').cloneNode(false);
  field.removeAttribute('id');
  field.placeholder = 'Transcribing…';
  field.setAttribute('aria-label', 'Transcript for ' + clip.file.name);
  clip.note = clip.text;
  clip.note.className = 'caption-state';
  clip.note.textContent = 'Finishing transcript…';
  clip.note.after(field);
  clip.text = field;
  bindWords(clip, words);
  ready();
  await caption(clip, clip.file, false);
  field.placeholder = 'Type a correction';
  clip.loading = false;
  ready();
}

function closeMic(t) {
  t.controller?.abort();
  clearTimeout(t.limit);
  clearTimeout(t.flush);
  t.stream?.getTracks().forEach(track => track.stop());
  t.node?.port.close();
  t.context?.close().catch(() => {});
  take = null;
  window.spoolTape?.release();
  $('draft').value = '';
  $('draft').oninput = $('draft').oncompositionstart = $('draft').oncompositionend = null;
  $('spectrum').getContext('2d').clearRect(0, 0, $('spectrum').width, $('spectrum').height);
  $('level').textContent = $('micState').textContent = '';
  $('draftStatus').textContent = 'Edit as you speak';
  $('live').hidden = true;
}

async function finish(t) {
  if (take !== t || expired()) return;
  closeMic(t);
  if (t.used < t.rate / 2) {
    statusText('Record at least half a second of speech.');
    return ready();
  }
  const clip = addClip(wav(t), t.stamp.slice(0,16).replace(' ','T'), true, t.code);
  if (!captions(t.code)) return ready();
  await reviewTranscript(clip, t.words);
}

function stop() {
  const t = take;
  if (!t || t.stopping) return;
  if (!t.node) { closeMic(t); ready(); return; }
  t.stopping = true;
  t.stream.getTracks().forEach(track => track.stop());
  t.node.port.postMessage('flush');
  t.flush = setTimeout(() => finish(t), 250);
  ready();
}

// Use the same mono microphone as the WAV. Each column is a measured spectrum,
// with extra resolution in the lower speech frequencies. No speaker connection.
function microphone(t, source) {
  const canvas = $('spectrum'), graph = canvas.getContext('2d');
  const analyser = t.context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = .36;
  analyser.minDecibels = -86;
  analyser.maxDecibels = -26;
  source.connect(analyser);
  const bins = new Uint8Array(analyser.frequencyBinCount);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const {width, height} = canvas;
  const step = reduced ? 32 : 8;
  let last = -Infinity, peak = 0, lastLabel = -Infinity;
  return (chunk, now) => {
    let power = 0;
    for (const sample of chunk) {
      power += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    const rms = Math.sqrt(power / chunk.length);
    t.recent = Math.max(t.recent * .97, rms);
    if (rms > Math.max(55, t.recent * .055)) t.lastSound = t.used;
    if (now - lastLabel >= .3) {
      const db = Math.round(20 * Math.log10(peak / 32768));
      const message = db >= -1 ? 'Too loud · move back' : now - t.lastSound/t.rate > 2
        ? (t.lastSound ? 'Quiet' : 'Check your microphone') : 'Mic input';
      if ($('micState').textContent !== message) $('micState').textContent = message;
      $('micState').classList.toggle('warning', db >= -1 || (!t.lastSound && now > 2));
      $('level').textContent = (peak ? db : '−∞') + ' dBFS';
      lastLabel = now;
      peak = 0;
    }
    if (reduced && now - last < .3) return;
    last = now;
    analyser.getByteFrequencyData(bins);
    graph.globalAlpha = 1;
    graph.globalCompositeOperation = 'copy';
    graph.drawImage(canvas, -step, 0);
    graph.globalCompositeOperation = 'source-over';
    graph.fillStyle = getComputedStyle(canvas).color;
    for (let y = 0; y < height; y++) {
      const bin = Math.floor(8000 * ((y+1) / height) ** 2 * analyser.fftSize / t.rate);
      graph.globalAlpha = (bins[bin] / 255) ** 1.6;
      graph.fillRect(width-step, height-y-1, step, 1);
    }
  };
}

async function record() {
  if (expired()) return;
  if (take) return stop();
  if (!$('permit').checked || clips.length >= maxClips || document.hidden) return;
  discard();
  clips.forEach(c => c.audio.pause());
  const t = take = {used:0, text:$('draft'), code:language.value, offset:0, recent:0, lastSound:0};
  ready();
  try {
    if (hosted) {
      const health = await fetch('/health', {cache:'no-store'});
      const info = health.ok && await health.json();
      if (take !== t || expired()) return;
      if (!info.clips_available) return unavailable('Editing is unavailable. Your microphone stayed off.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({audio:true});
    if (take !== t || expired()) return stream.getTracks().forEach(track => track.stop());
    t.stream = stream;
    const ctx = t.context = new AudioContext({sampleRate:32000});
    await ctx.audioWorklet.addModule('/capture.js');
    await ctx.resume();
    if (take !== t || expired()) return;
    t.rate = ctx.sampleRate;
    t.pcm = new Int16Array(t.rate * seconds);
    t.stamp = new Intl.DateTimeFormat('sv-SE', {timeZone:'Africa/Lagos', dateStyle:'short', timeStyle:'medium'}).format(new Date());
    const node = t.node = new AudioWorkletNode(ctx,'spool-capture',{numberOfOutputs:0, channelCount:1, channelCountMode:'explicit'});
    const interrupted = () => {
      if (take !== t) return;
      closeMic(t);
      statusText('Recording interrupted. Check your microphone and try again.');
      ready();
    };
    stream.getAudioTracks()[0].onended = interrupted;
    node.onprocessorerror = interrupted;
    $('clock').textContent = '0:00' + totalTime;
    $('live').hidden = false;
    $('captions').hidden = !captions(t.code);
    if (captions(t.code)) bindWords(t, {});
    const source = ctx.createMediaStreamSource(stream);
    const measure = microphone(t, source);
    window.spoolTape?.input([], 0, seconds);
    if (visitor) expire();
    t.limit = setTimeout(stop, seconds * 1000);
    ready();
    let next = 1.8 * t.rate, heard = 0, boundary = 0;
    node.port.onmessage = ({data}) => {
      if (take !== t) return;
      if (!data) return finish(t);
      const chunk = data.subarray(0, t.pcm.length - t.used);
      if (!chunk.length) return;
      t.pcm.set(chunk, t.used);
      t.used += chunk.length;
      measure(chunk, t.used / t.rate);
      window.spoolTape?.input(chunk, t.used / t.rate, seconds);
      const elapsed = Math.floor(t.used / t.rate);
      $('clock').textContent = Math.floor(elapsed/60) + ':' + String(elapsed%60).padStart(2,'0') + totalTime;
      if (t.used === t.pcm.length) return finish(t);
      const paused = t.used - t.lastSound >= .18 * t.rate;
      // Keep a recent breath even if it occurred while Whisper was busy.
      if (paused && t.lastSound > t.offset && t.used - t.offset >= 6 * t.rate) boundary = t.used;
      if (t.words && !t.stopping && !t.controller && t.lastSound > heard &&
          t.used >= next && (paused || t.used >= next + 1.2 * t.rate)) {
        const split = boundary > t.offset && boundary > heard && t.used - boundary < t.rate * 1.5;
        const end = split ? boundary : t.used;
        next = t.used + 1.8 * t.rate;
        heard = Math.min(t.lastSound, end);
        // Retire a window only at a pause, after its recognition succeeds.
        caption(t, wav(t, t.offset, end), true, split ? end : 0);
      }
    };
    source.connect(node);
  } catch (error) {
    if (take !== t) return;
    closeMic(t);
    statusText(error.name === 'NotAllowedError' ? 'Microphone access was denied. Allow it in site settings to record.'
      : 'Could not start the microphone. Check the input device or try a current browser.');
    ready();
  }
}
$('record').onclick = record;

function listen(row) {
  audio.currentTime = row.start_s;
  stopAt = row.end_s;
  audio.play().catch(() => { if (url) statusText('Press Play to listen.'); });
}

function terms(text) {
  const words = text.replaceAll('[Masked statement]', '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return new Set(words.filter(w => w.length >= 3 && !/^(the|and|for|how|who|why|what|which|where|when|did|was|are|you|can|our|this|that|about|with|say|said|have|has|had)$/.test(w)));
}
$('askTape').onsubmit = event => {
  event.preventDefault();
  if (visitor || expired()) return;
  const question = terms($('question').value);
  $('question').value = '';
  let hit, best = 0;
  for (const row of passages) {
    const score = [...terms(row.text)].filter(w => question.has(w)).length;
    if (score > best) { best = score; hit = row; }
  }
  if (hit) {
    $('answer').textContent = 'Closest match · ' + hit.date + ' · ' + hit.time;
    listen(hit);
  } else {
    audio.pause();
    $('answer').textContent = 'No matching words in this preview. Try a name or a specific topic.';
  }
};

function highlight() {
  const at = audio.currentTime;
  const index = passages.findIndex(row => row.start_s <= at && at < row.end_s);
  const row = passages[index];
  audio.dataset.passage = !row ? '' : visitor ? 'CLIP ' + ((row.source ?? index) + 1)
    : new Date(row.date+'T00:00:00').toLocaleDateString('en-GB', {day:'numeric',month:'short'}).toUpperCase();
  const current = $('lines').querySelector('[aria-current]');
  const next = audio.paused ? null : $('lines').children[index];
  if (current !== next) {
    current?.removeAttribute('aria-current');
    next?.setAttribute('aria-current', 'true');
  }
}
audio.addEventListener('wind', () => { stopAt = null; });
audio.onplay = highlight;
audio.ontimeupdate = () => {
  highlight();
  if (stopAt != null && audio.currentTime >= stopAt) {
    stopAt = null;
    audio.pause();
  }
};
audio.onpause = () => { stopAt = null; highlight(); };

function detail(row) {
  const bar = document.createElement('span');
  bar.className = 'sound soft';
  if (row.waveform?.length) {
    const ns = 'http://www.w3.org/2000/svg';
    const graph = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    graph.setAttribute('viewBox', '0 0 ' + row.waveform.length*4 + ' 24');
    graph.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', row.waveform.map((peak, i) =>
      'M' + (i*4+2) + ' ' + (12-peak*.11) + 'V' + (12+peak*.11)).join(' '));
    graph.append(path);
    bar.append(graph);
  }
  const cues = [], stats = row.acoustics;
  if (stats?.wpm && !row.redacted?.length) cues.push(stats.wpm + ' words/min');
  const pause = stats?.longest_pause_s || stats?.pause_before_s;
  if (pause >= .3) cues.push(pause.toFixed(1) + ' s pause');
  if (row.redacted?.length) cues.push('Masked');
  bar.append(cues.join(' · '));
  return bar;
}

function show(data) {
  const bytes = Uint8Array.from(atob(data.audio_base64), c => c.charCodeAt(0));
  url = URL.createObjectURL(new Blob([bytes], {type: 'audio/mpeg'}));
  audio.src = url;
  if (!visitor) $('save').href = url;
  passages = data.cut_map;
  $('askTape').hidden = visitor || !passages.some(row => terms(row.text).size);
  const notes = [];
  if (!$('storyOptions').hidden) {
    if (data.lens === 'story') {
      const level = $('storyOptions').querySelector(':checked').parentElement.textContent.trim();
      notes.push(`${level} · ${data.used_count} of ${clips.length} recordings · ${Math.round(passages.at(-1).end_s)} s`);
    } else {
      notes.push('Using original order. Story needs a readable transcript for each recording.');
    }
  }
  if (!hosted && $('mask').checked) {
    notes.push(passages.some(row => row.redacted?.length)
      ? 'Listen for any missed details before sharing.' : 'No matches detected. The words are unchanged.');
  }
  $('editNote').hidden = !notes.length;
  $('editNote').textContent = notes.join(' ');
  if (!hosted) $('resultTitle').textContent = data.lens === 'story' ? 'Your story' : 'Your preview';
  for (const [i,row] of passages.entries()) {
    const play = document.createElement('button');
    play.type = 'button';
    const time = document.createElement('time');
    time.textContent = visitor ? 'Clip ' + ((row.source ?? i)+1) : row.date+' · '+row.time;
    if (row.role === 'flashback') time.append(' · Flashback');
    else if (data.related?.includes(i)) time.append(' · Similar wording to the latest memo');
    play.append(time, document.createTextNode(row.text || 'Audio only'));
    if (row.waveform || row.acoustics || row.redacted?.length) play.append(detail(row));
    play.onclick = () => listen(row);
    $('lines').append(play);
  }
  $('result').hidden = false;
  statusText(visitor ? 'Leave this tab or press Clear to remove your clips.' : 'Takes, edits and preview clear in five minutes.');
  expire();
  $('resultTitle').focus();
}

$('form').onsubmit = async event => {
  event.preventDefault();
  if (expired()) return;
  ready();
  if ($('make').disabled) return;
  const body = new FormData();
  body.append('permission','yes');
  const headers = hosted ? {'X-Spool-Consent':$('consent').value} : {'X-Spool-Studio':'1'};
  if (hosted) body.append('consent', $('consent').value);
  else {
    body.append('lens', $('lensRow').hidden ? 'original' : $('lens').value);
    if (!$('storyOptions').hidden) {
      body.append('detail', $('form').elements.detail.value);
      if (!$('coverageRow').hidden && $('includeAll').checked) body.append('include_all', 'yes');
    }
    if ($('mask').checked) body.append('mask', $('names').value);
  }
  clips.forEach((clip,i) => {
    clip.audio.pause();
    body.append('file'+i, clip.file, 'memo');
    body.append('language'+i, clip.code);
    if (!hosted && clip.words?.fixed !== undefined) body.append('text'+i, clip.text.value);
    if (!hosted) body.append('when'+i, clip.date.value);
  });
  discard();
  const ctrl = pending = new AbortController();
  ready();
  statusText(hosted ? 'Making your edit…' : 'Making the preview on this computer…');
  try {
    const response = await fetch(hosted ? '/api/demo/weave-clips' : '/api/local-preview',
      {method:'POST', body, signal:ctrl.signal, headers, cache:'no-store'});
    const data = await response.json();
    if (pending !== ctrl || expired()) return;
    if (hosted && data.code === 'demo_cap_reached') {
      return unavailable('The demo limit was reached. Both clips were cleared. No edit was made.');
    }
    if (hosted && response.status === 503) return unavailable('Editing is unavailable. Both clips were cleared.');
    if (response.ok) show(data);
    else statusText(data.detail || 'Unable to process these recordings.');
  } catch {
    if (pending === ctrl) statusText('Preview interrupted. Please try again.');
  } finally {
    if (pending === ctrl) { pending = null; ready(); }
  }
};
reset();
