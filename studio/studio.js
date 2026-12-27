'use strict';

const $ = (id) => document.getElementById(id);
const STALE = 'Nothing was retried. Press Refresh to get the current version, then try again.';
const RUN = 'Check Activity and Box Drafts before trying again. An interrupted upload may have reached Box.';
const lagos = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos', dateStyle: 'short', timeStyle: 'short' });

let state = null;
let busy = false;
const selected = new Set(); // Each ID refers to one immutable Box version.
const heard = new Set();    // preview IDs whose audio played to the end

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function button(text, id, onClick, context) {
  const b = el('button', text);
  b.type = 'button';
  b.id = id;
  if (context) b.setAttribute('aria-label', `${text}: ${context}`);
  b.addEventListener('click', onClick);
  return b;
}

function when(iso) {
  const raw = String(iso);
  const date = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : raw + 'Z'); // server times are UTC
  const t = el('time', raw);
  if (!isNaN(date)) {
    t.dateTime = date.toISOString();
    t.textContent = lagos.format(date);
  }
  return t;
}

function player(url, label) {
  let ok = false;
  try { ok = /^https?:$/.test(new URL(url, location.href).protocol); } catch { /* not a URL */ }
  if (typeof url !== 'string' || !url || !ok) return null;
  const a = el('audio');
  a.controls = true;
  a.preload = 'none';
  a.src = url;
  a.setAttribute('aria-label', label);
  return a;
}

function transcript(text) {
  if (!text) return '';
  const d = el('details');
  d.append(el('summary', 'Transcript'), el('p', String(text), 'transcript'));
  return d;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(path, body === undefined
      ? { cache: 'no-store', headers: { Accept: 'application/json' } }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Spool-Studio': '1' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('The studio service could not be reached.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* no JSON body */ }
  if (!res.ok) throw new Error(data && typeof data.detail === 'string' ? data.detail : `The request failed (HTTP ${res.status}).`);
  return data;
}

async function load() {
  const data = await api('/api/state');
  if (!data || typeof data !== 'object') throw new Error('The studio state could not be read.');
  state = data;
  render();
}

function setBusy(on) {
  busy = on;
  document.body.setAttribute('aria-busy', String(on));
  for (const c of document.querySelectorAll('button, input, textarea, select')) {
    if (c.id === 'stop' && !state?.budget?.stopped) continue;
    if (on) {
      c.dataset.was = c.disabled;
      c.disabled = true;
    } else if ('was' in c.dataset) {
      c.disabled = c.dataset.was === 'true';
      delete c.dataset.was;
    }
  }
  if (!on) updateBar();
}

function showError(detail, hint) {
  $('error').hidden = !detail;
  $('error-detail').textContent = detail || '';
  $('error-hint').textContent = hint || '';
}

// One action at a time. `work` is the POST (null for a plain refresh); state reloads only after it succeeds.
async function act(work, done, hint) {
  if (busy) return;
  const focusId = document.activeElement && document.activeElement.id;
  setBusy(true);
  showError();
  $('notice').textContent = 'Working…';
  let posted = false;
  try {
    if (work) {
      await work();
      posted = true;
    }
    await load();
    $('notice').textContent = typeof done === 'function' ? done() : done;
  } catch (e) {
    $('notice').textContent = '';
    showError(e.message, posted
      ? 'The action went through, but this page could not reload. Do not repeat it. Press Refresh.'
      : hint);
  }
  setBusy(false);
  const back = focusId && $(focusId);
  if (back && !back.disabled) back.focus();
  else if (focusId) $('notice').focus();
}

const sampleUrl = (m) => `/api/memos/${encodeURIComponent(m.box)}/sample`;

function confirmCloud(scope, label, submit) {
  const dialog = $('approval'), agree = $('agree');
  $('approval-title').textContent = label + '?';
  $('scope').textContent = scope;
  $('send').textContent = label;
  agree.checked = false;
  $('send').disabled = true;
  agree.onchange = () => { $('send').disabled = !agree.checked; };
  dialog.returnValue = '';
  dialog.onclose = () => {
    const approved = dialog.returnValue === 'send' && agree.checked;
    agree.checked = false;
    if (approved) submit(agree.value);
  };
  dialog.showModal();
}

function requestEdit(body, done) {
  let scope = body.sample_memo_id
    ? 'This private preview may include earlier days you allowed in demos.'
    : 'Only selected recordings are used. The latest Lagos day is the story. Earlier days are searched for context.';
  if (body.lens === 'story') {
    const n = body.memo_ids.length;
    scope = `${detailLabel(body.detail)} story from ${n} selected recording${n === 1 ? '' : 's'}.`;
    if (n > 1) scope += body.include_all
      ? ' Each recording must contribute a passage or the edit will stop.'
      : ' Claude may leave out recordings.';
  }
  confirmCloud(scope, 'Send to Claude', consent => act(
    () => api('/api/run-weave', { ...body, consent }), done, RUN));
}

const detailLabel = value => ({concise:'Concise', balanced:'Balanced', detailed:'Detailed'})[value];

function permissionButton(m, purpose) {
  const enabled = !m[`${purpose}_ok`];
  const label = (enabled ? 'Allow ' : 'Stop ') + {live:'live edits', ask:'public answers', schedule:'scheduled edits'}[purpose];
  const apply = consent => act(() => api(`/api/memos/${encodeURIComponent(m.box)}/permission/${purpose}`,
    { enabled, version: m.version, grant_id: m[`${purpose}_id`], consent }), 'Permission updated.', STALE);
  const scope = purpose === 'ask'
    ? 'Anyone can search this recording with a question. Spool can play any matching passage in your voice without further review. It sends the question to Pinecone and Claude and can send Claude the matching passages. Only allow a recording you would share in full.'
    : purpose === 'live'
    ? 'Anyone can start a new edit and hear whole passages from this version without your review. Each request can send text to Pinecone and Claude until you withdraw permission.'
    : 'Spool can process this version in nightly and Sunday drafts, including as earlier context, until you withdraw permission. Drafts stay private until you publish them in Box.';
  return button(label, `${purpose}-${m.box}`, () => {
    if (enabled) confirmCloud(`${m.filename} · version ${m.version}. ${scope}`, label, apply);
    else apply();
  }, m.filename);
}

function toggleDemo(m) {
  if (m.demo_sample) {
    act(() => api(sampleUrl(m), { demo_sample: false, version: m.version, sample_id: m.sample_id }).then(() => {
      // Fresh review: earlier listens no longer count for this recording's previews.
      for (const x of state.samples) if (x.target === m.sample_id) heard.delete(x.preview_id);
    }), 'Withdrawn from demos. Allowing it again needs a fresh review.', STALE);
    return;
  }
  const d = $('confirm');
  $('confirm-name').textContent = m.filename;
  d.returnValue = '';
  d.addEventListener('close', () => {
    if (d.returnValue === 'ok') {
      act(() => api(sampleUrl(m), { demo_sample: true, version: m.version, sample_id: m.sample_id }),
        'Allowed in demos. Prepare a sample preview to review it.', STALE);
    }
  }, { once: true });
  d.showModal();
}

function memoRow(m) {
  const li = el('li', null, 'memo');
  const id = `memo-${m.box}`;
  const box = el('input');
  box.type = 'checkbox';
  box.id = id;
  box.checked = selected.has(m.id);
  box.disabled = !m.recorded;
  box.addEventListener('change', () => {
    if (box.checked) selected.add(m.id); else selected.delete(m.id);
    updateBar();
  });
  const label = el('label', m.filename);
  label.htmlFor = id;

  const time = el('p');
  if (m.recorded) {
    time.append(when(m.recorded), ` · v${m.version}`);
    if (m.duration_s) time.append(` · ${m.duration_s.toFixed(1)} s`);
  } else {
    time.textContent = 'No recording time. In Box, prefix the original with YYYY-MM-DD HH-MM (Lagos), then sync.';
    time.id = `${id}-why`;
    box.setAttribute('aria-describedby', time.id);
  }

  const status = el('p', [m.ingest_status || (m.ingested ? 'Ingested' : 'Not ingested'),
    m.late && 'arrived after the nightly cutoff', m.schedule_ok && 'scheduled',
    m.demo_sample && 'demo preview allowed', m.live_ok && 'live edits allowed',
    m.ask_ok && 'public answers allowed'].filter(Boolean).join(' · '), 'soft');
  const actions = el('div', null, 'actions');
  actions.append(button(m.demo_sample ? 'Withdraw from demos' : 'Allow in demos', `demo-${m.box}`, () => toggleDemo(m), m.filename));
  if (m.recorded || m.schedule_ok) actions.append(permissionButton(m, 'schedule'));
  if (m.demo_sample) {
    if (m.ingested || m.live_ok) actions.append(permissionButton(m, 'live'));
    if (m.ingested || m.ask_ok) actions.append(permissionButton(m, 'ask'));
    const prep = button('Prepare sample preview', `prep-${m.box}`, () => requestEdit(
      { kind: 'test', sample_memo_id: m.sample_id },
      'Sample preview requested. Refresh if it is not listed under Demo samples yet.'), m.filename);
    prep.disabled = !state.editing || !m.ingested;
    if (!state.editing) prep.setAttribute('aria-describedby', 'editing-off');
    actions.append(prep);
  }
  li.append(box, label, time, status, actions);
  return li;
}

function passages(edit, audio) {
  if (!audio || !edit.cut_map?.length) return transcript(edit.transcript);
  const list = el('details');
  list.append(el('summary', 'Dated transcript'));
  for (const part of edit.cut_map) {
    const bar = el('div', null, 'actions');
    const jump = el('button', `${part.date} · ${part.start_s.toFixed(1)} s`);
    jump.type = 'button';
    jump.onclick = () => {
      audio.currentTime = part.start_s;
      audio.play().catch(error => {
        if (error.name !== 'AbortError') showError('Preview unavailable.', STALE);
      });
    };
    bar.append(jump);
    if (part.method) bar.append(el('span', part.method, 'soft'));
    if (part.role === 'flashback') bar.append(el('span', 'Flashback'));
    if (part.redacted?.length) bar.append(el('span', 'Masked audio'));
    list.append(bar, el('p', part.text, 'transcript'));
  }
  return list;
}

function sampleRow(x) {
  const memo = state.memos.find((m) => m.sample_id === x.target);
  const withdrawn = Boolean(memo && !memo.demo_sample);
  const li = el('li');
  const title = x.title || 'Untitled sample';
  li.append(
    el('h3', title),
    el('p', withdrawn ? 'Withdrawn from demos' : x.saved_id ? 'Approved for demos' : 'Private preview'),
    el('p', memo ? `From ${memo.filename}` : 'Its recording is no longer listed.', 'soft'),
  );
  const audio = player(x.audio_url, `Sample: ${title}`);
  li.append(audio || el('p', 'No audio to review.', 'soft'), passages(x, audio));
  if (withdrawn) {
    li.append(el('p', 'Allow the recording again and prepare a fresh preview to review it.'));
    return li;
  }
  if (x.saved_id || !memo || !audio || !x.digest) return li;

  const approve = button('Approve sample for demos', `approve-${x.preview_id}`, () => act(
    () => api(sampleUrl(memo), { demo_sample: true, version: memo.version, sample_id: memo.sample_id, approve_digest: x.digest, preview_id: x.preview_id }),
    'Sample approved for demos.', STALE), title);
  const hint = el('span', 'Listen to the end to approve.', 'soft');
  hint.id = `approve-why-${x.preview_id}`;
  approve.setAttribute('aria-describedby', hint.id);
  approve.disabled = !heard.has(x.preview_id);
  hint.hidden = !approve.disabled;
  audio.addEventListener('ended', () => {
    if (audio.played.length !== 1 || audio.played.start(0) > 0.15 ||
        audio.played.end(0) < audio.duration - 0.15) {
      hint.textContent = 'Play the whole preview before approving.';
      return;
    }
    heard.add(x.preview_id);
    hint.hidden = true;
    if (busy) approve.dataset.was = 'false'; else approve.disabled = false;
  });
  const bar = el('div', null, 'actions');
  bar.append(approve, hint);
  li.append(bar);
  return li;
}

function episodeRow(e) {
  const li = el('li');
  const title = e.title || 'Untitled';
  let what = 'Draft episode';
  if (e.status === 'published') what = 'Published episode';
  else if (e.status === 'unpublished') what = 'Unpublished episode';
  else if (e.status === 'upload pending') what = 'Upload unconfirmed. Check Box Drafts.';
  else if (e.kind === 'test') what = 'Private test draft';

  const meta = el('p', null, 'soft');
  meta.append(el('span', e.filename || e.kind, 'mono'), ' created ', when(e.created));
  li.append(el('h3', title), el('p', what), meta);
  if (e.detail) li.append(el('p', `${detailLabel(e.detail)} · ${e.used_count} of ${e.selected_count} recordings`));
  if (e.date_range) li.append(el('p', [].concat(e.date_range).join(' to '), 'mono'));
  const audio = player(e.audio_url, `Audio: ${title}`);
  li.append(audio || el('p', 'No audio.', 'soft'), passages(e, audio));
  if (e.status === 'upload pending') {
    li.append(button('Recover Box upload', `recover-${e.id}`, () => act(
      () => api(`/api/episodes/${encodeURIComponent(e.id)}/recover`, {}),
      'Box upload confirmed.', RUN), title));
  }
  return li;
}

function jobRow(j) {
  const li = el('li');
  li.append(when(j.at), ' ', [j.origin, j.kind, j.period, j.status, j.reason,
    j.elapsed_ms != null && `${j.elapsed_ms} ms`].filter(Boolean).join(' · '));
  return li;
}

function fill(id, items, row, empty) {
  $(id).replaceChildren(...(items.length ? items.map(row) : [el('li', empty, 'soft')]));
}

function updateBar() {
  const n = selected.size;
  $('storyOptions').hidden = $('lens').value !== 'story';
  $('coverageRow').hidden = n < 2;
  const tooMany = !$('storyOptions').hidden && $('includeAll').checked && n > 24;
  $('make-test').disabled = busy || !state || !state.editing || n === 0 || tooMany;
  $('sel-count').textContent = tooMany ? 'Choose up to 24 recordings to include every one.'
    : n ? `${n} selected` : 'Select recordings to include.';
  // A hidden element still describes, so only point at the notice while it applies.
  $('make-test').setAttribute('aria-describedby', state && !state.editing ? 'sel-count editing-off' : 'sel-count');
}

function render() {
  const s = state;
  for (const key of ['memos', 'samples', 'episodes', 'jobs']) if (!Array.isArray(s[key])) s[key] = [];

  const line = $('sync-line');
  line.replaceChildren();
  if (s.sync_error) line.append(el('strong', 'Last Box sync failed. Check the Box connection, then sync again.'));
  if (s.synced) line.append('Synced ', when(s.synced)); else line.append('Not synced yet.');

  for (const id of [...selected]) if (!s.memos.some((m) => m.id === id && m.recorded)) selected.delete(id);
  $('editing-off').hidden = Boolean(s.editing);
  $('watchlist').value = (s.watchlist || []).join('\n');
  fill('memos', s.memos, memoRow, 'No recordings yet. Sync Box to fetch them.');
  fill('samples', s.samples, sampleRow, 'No sample previews. Allow a recording in demos, then prepare a preview.');
  fill('episodes', s.episodes, episodeRow, 'No drafts or episodes yet.');
  fill('jobs', s.jobs, jobRow, 'No jobs yet.');
  $('runs').textContent = `Runs used: ${s.runs_used}`;

  $('budget').hidden = !s.budget;
  if (s.budget) {
    const b = s.budget;
    $('balance').textContent = b.enabled
      ? `USD ${(b.remaining / 100).toFixed(2)} left after reservations through ${b.until}`
      : 'Cloud spending paused';
    $('stop').textContent = b.stopped ? 'Remove spending pause' : 'Pause cloud edits';
    $('stop').onclick = async () => {
      if (!busy) return act(() => api('/api/budget', { stopped: !b.stopped }),
        'Spending controls updated.', STALE);
      $('stop').disabled = true;
      try {
        await api('/api/budget', { stopped: true });
        $('balance').textContent = 'Cloud spending paused';
      } catch (err) {
        $('stop').disabled = false;
        showError(err.message, 'Pause failed. Try again.');
      }
    };
    $('stop').disabled = false;
  }
  const folders = [];
  for (const [name, id] of Object.entries(s.folders || {})) folders.push(el('dt', name), el('dd', String(id)));
  $('folders').replaceChildren(...folders);
  $('folders').closest('section').hidden = !folders.length;

  $('main').hidden = false;
  updateBar();
}

const LOAD_HINT = 'Nothing was retried. Check that the studio service is running, then press Refresh.';

$('sync').addEventListener('click', () => act(() => api('/api/sync-box', {}),
  () => (state.sync_error ? '' : 'Box synced.'),
  'Nothing was retried. Check the Box connection, then press Sync Box again.'));
$('refresh').addEventListener('click', () => act(null, '', LOAD_HINT));
$('saveTerms').onclick = () => {
  const terms = $('watchlist').value.split('\n').map(t => t.trim()).filter(Boolean);
  act(() => api('/api/watchlist', {terms}), 'Private phrases saved.', 'Check the list and try again.');
};
$('lens').onchange = $('includeAll').onchange = updateBar;
$('make-test').addEventListener('click', () => {
  const body = { kind: 'test', memo_ids: [...selected], lens: $('lens').value };
  if (body.lens === 'story') {
    body.detail = $('storyOptions').querySelector('input[name=detail]:checked').value;
    body.include_all = selected.size > 1 && $('includeAll').checked;
  }
  requestEdit(body, 'Draft sent to Box. Your selection and settings are unchanged.');
});

act(null, '', LOAD_HINT);
