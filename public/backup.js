'use strict';
// Backup, for anyone who asks. A passkey opens it. This device keeps its own copy of every note, so nothing here
// can lose one, and whatever fails is tried again the next time Spool is opened or a note is saved.
window.spoolBackup = app => {
  const {$, device, icon} = app, notice = 'backup-v1', shelf = 'spool-backup', sheet = $('backupSheet'), stories = $('stories'), door = $('backup');
  const json = {'Content-Type':'application/json'}, count = n => n+(n === 1 ? ' note' : ' notes');
  let left, made, wanted = false, state = {}, night = {}, running, again, timer, trouble = '', behind = false, halt = false, doing = '', strangers = [];

  // Which backup this device belongs to, and deleted notes that their backup hasn't heard about yet.
  const recall = () => { try { return {gone:[], ...JSON.parse(localStorage.getItem(shelf))}; } catch { return {gone:[]}; } };
  const note = fields => { try { localStorage.setItem(shelf,JSON.stringify({...recall(),...fields})); } catch {} };

  // Every call names the backup it means, so a tab that is behind can never change another one.
  async function call(path, {wait = 40000, as = state.open && state.account, headers, ...options} = {}) {
    const response = await fetch('/api/'+path,{credentials:'same-origin', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(wait),
      headers:{...headers, ...(as && {'X-Spool-Account':as})}, ...options});
    if (response.ok) return response;
    const {detail} = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof detail === 'string' ? detail : 'Spool couldn’t be reached. Your notes are safe here.'),
      {name:'Refused', status:response.status, retry:Number(response.headers.get('Retry-After'))});
  }

  // ---- passkeys
  const bytes = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c => c.charCodeAt(0));
  const text = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  async function passkey(path, action, names) {
    const ask = await (await call(path,{method:'POST', headers:json, body:JSON.stringify({notice})})).json(), own = item => ({...item, id:bytes(item.id)});
    const publicKey = {...ask, challenge:bytes(ask.challenge), ...(ask.user && {user:own(ask.user), excludeCredentials:(ask.excludeCredentials || []).map(own)})};
    const {id, rawId, type, response} = await navigator.credentials[action]({publicKey});
    const reply = {id, type, rawId:text(rawId), response:Object.fromEntries(names.map(name => [name,text(response[name])]))};
    return (await call(path+'/done',{method:'POST', headers:json, body:JSON.stringify(reply)})).json();
  }
  const create = () => passkey('account/new','create',['clientDataJSON','attestationObject']);
  const enter = () => passkey('account/open','get',['clientDataJSON','authenticatorData','signature','userHandle']);

  // ---- keeping both sides the same. Each detail that was changed here since it was last sent wins; the rest comes from the backup.
  const metaOf = ({rate, open, interrupted, kept, sent, ...meta}) => meta;
  const flat = meta => JSON.stringify(Object.entries(meta).filter(([,value]) => value !== undefined).sort(([a],[b]) => a < b ? -1 : 1));
  async function settle(id, fields) {
    await device.update(id,fields).catch(() => {});   // it may have been deleted meanwhile
    Object.assign(app.items().find(item => item.id === id) || {},fields);
  }
  // Deleted notes are told to the backup they were in, whichever one is open now.
  async function clear(account) {
    for (const [id, owner] of recall().gone) {
      if (owner !== account) continue;
      await call('backup/'+id,{method:'DELETE', as:account}).catch(error => { if (error.status !== 404) throw error; });
      note({gone:recall().gone.filter(([other, whose]) => other !== id || whose !== owner)});
    }
  }
  async function pass() {
    state = await (await call('backup',{as:''})).json();
    if (!state.open) return;
    await tonight();
    const {account} = state, as = {as:account};
    note({account});
    if (recall().gone.some(([, owner]) => owner === account)) {
      await clear(account);
      state = await (await call('backup',as)).json();
      if (state.account !== account) { again = true; return; }
    }
    const put = (item, sound) => {
      const body = new FormData(), sent = JSON.stringify(metaOf(item));
      body.set('meta',sent);
      if (sound) body.set('audio',sound,'note');
      return call('backup/'+item.id,{method:'PUT', body, wait:120000, ...as}).then(() => settle(item.id,{sent, kept:account}));
    };
    const gone = new Set(recall().gone.filter(([, owner]) => owner === account).map(([id]) => id)), here = new Map((await device.list()).map(item => [item.id,item])), there = new Map(state.notes.filter(({id}) => !gone.has(id)).map(one => [one.id,one]));
    // A note that was backed up once and isn't there now was deleted on another device. It is never sent back.
    // One that belongs to another backup may be another person's, so it waits for a yes.
    const missing = [...here.values()].filter(item => !there.has(item.id) && item.kept !== account);
    const up = missing.filter(item => !item.kept), down = [...there.values()].filter(({id}) => !here.has(id));
    strangers = missing.filter(item => item.kept).map(({id}) => id);
    let moved = 0, changed = false, full = false, refused = '', misses = 0;
    // One note that can't go up or come back doesn't hold up the others. A service that is away does.
    const skip = error => {
      if (!['Refused','Error'].includes(error.name) || [401,409,429].includes(error.status) || error.status >= 500 && ++misses > 2) throw error;
      full ||= error.status === 422; refused = error.message;
    };
    const step = () => { doing = up.length+down.length ? (up.length ? 'Backing up ' : 'Bringing back ')+(++moved)+' of '+(up.length+down.length) : ''; paint(); };
    for (const item of up) {
      if (halt) return;
      step();
      if (full) continue;
      const sound = await device.read(item.id).catch(() => null);
      if (!sound) continue;   // deleted a moment ago
      try { await put(item,sound); }
      catch (error) { skip(error); continue; }
      there.set(item.id,{id:item.id, read:null, meta:metaOf(item)});
    }
    for (const {id, meta} of down) {
      if (halt) return;
      step();
      let sound;
      try {
        sound = await (await call('backup/'+id+'/audio',{wait:120000, ...as})).blob();
        if (sound.size !== meta.bytes) throw new Error('A note came back incomplete. Spool will try again.');
      } catch (error) { skip(error); continue; }
      const whole = meta.night && !meta.dressed ? await app.dress(meta,sound).catch(() => meta) : meta;
      await device.restore({...whole, id, kept:account, sent:JSON.stringify(meta)},sound);
      changed = true;
      if (meta.night && Date.now()-meta.created < 1728e5) left = {id, title:meta.title};
    }
    for (const {id, meta} of there.values()) {
      const item = here.get(id);
      if (!item || up.includes(item)) continue;
      if (item.kept === account && flat(metaOf(item)) === flat(meta) && item.sent === JSON.stringify(meta)) continue;
      const next = await device.update(id,now => {   // as it is now, not as it was when this pass began
        const base = now.kept === account && now.sent ? JSON.parse(now.sent) : {};
        const own = Object.entries(metaOf(now)).filter(([key,value]) => JSON.stringify(value) !== JSON.stringify(base[key]));
        return {...meta, ...Object.fromEntries(own), sent:JSON.stringify(meta), kept:account};
      }).catch(() => null);
      if (!next) continue;   // deleted a moment ago
      if (flat(metaOf(next)) !== flat(metaOf(item))) changed = true;
      if (flat(metaOf(next)) !== flat(meta)) await put(next).catch(skip);
    }
    state.notes = [...there.values()];
    doing = ''; trouble = refused; behind = !!refused; paint();
    if (changed) await app.refresh();
    if (left) {
      const {id, title} = left, hear = app.node('button','Play');
      left = null; hear.type = 'button';
      hear.onclick = () => { app.status(''); app.open(id); };
      if (stories.open) { made = id; ended = 'Spool made “'+title+'”.'; paint(); }
      else app.status('Spool made “'+title+'”. ',false,undefined,hear);
    }
    if (misses) timer = setTimeout(sync,300000);
    misses = 0;
    for (const one of there.values()) {
      if (halt) return;
      const item = (await device.list()).find(({id}) => id === one.id), bare = item && !item.transcript && !item.edited;
      if (item?.kind !== 'take' || !(one.read === null || one.read === 'done' && bare)) continue;
      let parts;
      try { ({parts} = await (await call('backup/'+one.id+'/read',{method:'POST', wait:100000, ...as})).json()); }
      catch (error) { if ([401,409,429].includes(error.status)) throw error; one.read = 'failed'; if (++misses > 2) break; continue; }   // the note itself is safe
      one.read = parts ? 'done' : 'failed';
      if (parts?.length && bare) { await app.append(one.id,parts,item.duration); again = true; }
    }
  }
  function sync() {
    clearTimeout(timer);
    if (!recall().account || !navigator.onLine) return Promise.resolve();
    if (running) { again = true; return running; }
    const work = async () => {
      do { again = behind = false; trouble = ''; await pass(); } while (again && !halt);
    };
    running = (navigator.locks ? navigator.locks.request(shelf,work) : work()).catch(error => {
      doing = '';
      if (error.status === 401) state.open = false;
      if (error.status === 409) { timer = setTimeout(sync,500); return; }   // another backup was opened: begin again with that one
      // The server turned these away before doing anything, so asking again later costs nothing.
      if (error.status === 429) timer = setTimeout(sync,1000*Math.min(3600,Math.max(3,error.retry || 5)));
      else {
        if (error.status >= 500) timer = setTimeout(sync,60000);   // a service is away for a moment
        behind = true; trouble = error.name === 'Refused' || error.name === 'Error' ? error.message : 'Some notes aren’t backed up yet. Spool tries again when you open it.';
      }
    }).finally(() => { running = null; paint(); });
    return running;
  }
  // After a change, once things are quiet.
  function changed() { if (recall().account) { clearTimeout(timer); timer = setTimeout(sync,1200); } }
  function forget(item) {
    // It may be on its way to this device's backup right now, so that one is told. A note from another backup only leaves this device.
    const owner = recall().account;
    if (!owner || item.kept && item.kept !== owner) return;
    note({gone:[...recall().gone,[item.id,owner]]});
    changed();
  }
  addEventListener('online',sync);
  document.addEventListener('visibilitychange',() => { if (!document.hidden) changed(); });

  async function related(items) {
    if (!state.open || !navigator.onLine) return [];
    const {notes} = await (await call('related',{method:'POST', headers:json, body:JSON.stringify({ids:items.map(({id}) => id)}), wait:12000})).json();
    return notes.map(({id, said}) => ({said, item:app.items().find(item => item.id === id && item.kind === 'take')})).filter(({item}) => item);
  }

  // ---- the sheet
  function paint() {
    const mute = state.notes?.filter(one => one.read === 'failed').length;
    const open = !!state.open, before = !!recall().account && !open;
    door.hidden = !(state.available || recall().account);
    door.toggleAttribute('data-on',open);
    door.title = open ? 'Backup is on' : 'Back up your notes'; door.setAttribute('aria-label',door.title);
    $('backupTitle').textContent = open ? behind ? 'Some notes aren’t backed up' : strangers.length || !state.notes.length ? 'Backup is on' : 'Your notes are backed up' : before ? 'Open your backup' : wanted ? 'First, a locked backup' : 'Keep your notes safe';
    $('backupWhy').textContent = (wanted ? 'It’s the copy Spool listens to while you sleep. You open it' : 'Open them on any device')+' with a passkey. No email, no password.';
    $('backupOffer').hidden = open || before;
    $('backupFacts').hidden = open;
    $('backupMore').hidden = !open;
    $('backupNew').hidden = $('backupOpen').hidden = open;
    $('backupNew').textContent = before ? 'Start a new backup' : 'Create a passkey'; $('backupNew').classList.toggle('primary',!before);
    $('backupOthers').hidden = !open || !strangers.length;
    $('backupOthersText').textContent = count(strangers.length)+' on this device '+(strangers.length === 1 ? 'is' : 'are')+' from another backup.';
    $('backupOpen').classList.toggle('primary',before);
    $('backupNo').textContent = open ? 'Done' : 'Not now'; $('backupNo').classList.toggle('primary',open);
    const said = trouble || doing || (open ? !state.notes.length ? 'Notes you add are backed up.' : count(state.notes.length)+'. Open them on any device with '+(state.passkeys > 1 ? 'any of your '+state.passkeys+' passkeys.' : 'your passkey.')+(mute ? ' Spool couldn’t write down the words of '+count(mute)+'.' : '') : before ? 'Use your passkey to go on backing up.' : '');
    app.status(said,!!trouble,$('backupState'));
    app.list($('backupDetails'),state.details || {});
    dusk();
  }
  async function look() {
    try { state = await (await call('backup',{wait:10000, as:''})).json(); } catch { state = {...state, available:state.available}; }
    if (state.available || state.open) await tonight();
    told = true;
    paint();
  }

  // ---- the nights: Spool opens the backup by itself while someone sleeps, once they said yes
  let listening = false, ended = '', told = false;
  const zone = () => -new Date().getTimezoneOffset();
  async function tonight() {
    try { night = await (await call('night',{wait:10000})).json(); } catch { return; }
    if (night.on && night.zone !== zone()) turn(true).catch(() => {});   // they travelled, or the clocks changed
    app.controls();
    paint();
  }
  const turn = on => call('night',{method:'PUT', headers:json, body:JSON.stringify({on, notice:night.notice, zone:zone()})});
  function dusk() {
    const {on, last, available, left:runs} = night, open = told && !!state.open, notes = state.notes || [], takes = app.items().some(item => item.kind === 'take'), heard = notes.some(one => one.read === 'done');
    const wait = !available ? 'Spool can’t listen right now.' : runs < 1 ? 'That’s enough for today.' : !notes.length && !takes ? 'Record a note for it to hear.'
      : heard ? '' : !notes.length || notes.some(one => one.read !== 'failed') ? 'Spool is still writing down your words.' : 'Spool couldn’t write down your words.';
    $('nightBox').hidden = told && !(available || on);
    $('byHand').hidden = !takes;
    $('nightWord').textContent = listening ? 'Listening…' : on ? 'On' : '';
    $('nightOffer').hidden = !!on; $('nightAgree').hidden = $('nightFacts').hidden = !open || !!on; $('nightNeeds').hidden = $('nightSet').hidden = open || !told;
    $('nightNeeds').textContent = recall().account ? 'Your backup is closed.' : 'It needs a locked backup and a passkey.';
    $('nightSet').textContent = recall().account ? 'Open your backup' : 'Set up nights';
    $('nightOn').hidden = !open || !!on; $('nightOff').hidden = !on || listening;
    $('nightNow').hidden = !on || listening || !!wait || !!made;
    $('nightPlay').hidden = !made;
    if (!on) $('nightSteps').replaceChildren();
    else if (!listening && !ended && last) last.steps.forEach(window.spoolNight.teller($('nightSteps')));
    app.status(ended || (!told ? 'Checking…' : listening || !on ? '' : [last ? '' : 'The first night is tonight.',wait].filter(Boolean).join(' ')),false,$('nightState'));
  }
  // Nights need a backup. Someone who asks for them without one goes through it and comes back.
  $('nightSet').onclick = () => { stories.close(); wanted = true; door.onclick(); };
  $('nightPlay').onclick = () => { const id = made; stories.close(); app.open(id); };
  stories.addEventListener('close',() => { made = undefined; if (!listening) ended = ''; });
  $('nightOn').onclick = $('nightOff').onclick = async event => {
    const on = event.currentTarget === $('nightOn');
    ended = '';
    try { await turn(on); await tonight(); (!on ? $('nightOn') : $('nightNow').hidden ? $('nightOff') : $('nightNow')).focus(); }
    catch (error) { ended = error.name === 'Refused' ? error.message : 'Spool couldn’t be reached. Nothing changed.'; paint(); }
  };
  $('nightNow').onclick = async () => {
    if (listening) return;
    listening = true; ended = ''; made = undefined; paint();
    let end;
    try {
      const tell = window.spoolNight.teller($('nightSteps'),app.moving);
      end = await window.spoolNight.follow(await call('night/now',{method:'POST', wait:230000}),tell);
      ended = end.outcome === 'story' ? 'Your story is ready.' : end.outcome === 'question' ? end.morning > new Date().toLocaleDateString('en-CA') ? 'Spool will ask you on '+window.spoolNight.dayOf(end.morning)+'.' : '“'+end.question+'”' : '';
    } catch (error) { ended = error.name === 'Refused' ? error.message : 'The connection was lost. If Spool made something, it will be here soon.'; }
    listening = false;
    const said = ended;
    await tonight(); ended = said; paint();
    if (end?.outcome === 'story') sync();
  };
  sheet.addEventListener('close',() => { wanted = false; });
  door.onclick = () => { trouble = running ? trouble : ''; paint(); sheet.showModal(); if (!running && !state.open) look(); };

  let asking = false;
  async function ask(work, after) {
    if (asking) return;
    asking = true; trouble = ''; doing = 'Waiting for your passkey.'; paint();
    for (const button of [$('backupNew'),$('backupOpen'),$('backupAdd')]) button.disabled = true;
    try {
      const {account} = await work();
      note({account});
      doing = ''; await after();
    } catch (error) {
      doing = '';
      trouble = error.name === 'NotAllowedError' || error.name === 'AbortError' ? 'No passkey was used. Try again when you’re ready.'
        : error.name === 'InvalidStateError' ? 'This device already has a passkey for your backup.'
        : error.name === 'Refused' ? error.message
        : navigator.onLine ? 'This browser can’t use passkeys here. Try your phone, or another browser.' : 'You’re offline. Your notes are safe here.';
      if ([401,409].includes(error.status)) await look();   // this sheet was behind
    }
    asking = false;
    for (const button of [$('backupNew'),$('backupOpen'),$('backupAdd')]) button.disabled = false;
    paint();
  }
  const begin = async () => {
    const back = wanted;
    await look(); sync();
    if (back && sheet.open && night.available) { sheet.close(); paint(); stories.showModal(); }
  };
  $('backupNew').onclick = () => ask(create,begin);
  $('backupTake').onclick = async () => {
    for (const id of strangers) await settle(id,{kept:undefined, sent:undefined});
    strangers = []; paint(); sync();
  };
  $('backupOpen').onclick = () => ask(enter,begin);
  $('backupAdd').onclick = () => ask(create,async () => { await look(); app.status('Passkey added.'); });
  // Deletions that another backup still has to hear about are kept.
  function leave() {
    clearTimeout(timer);
    note({account:undefined}); strangers = [];
    state = {...state, open:false}; night = {available:night.available};
    sheet.close(); app.controls(); paint();
  }
  $('backupLeave').onclick = async () => {
    // What is on its way arrives first, so a deletion can't miss it.
    halt = true; trouble = ''; doing = 'Signing out.'; paint();
    await Promise.race([running, new Promise(done => setTimeout(done,20000))]);
    halt = false; doing = '';
    try { await clear(state.account); await call('account/close',{method:'POST'}); }
    catch (error) { trouble = error.name === 'Refused' ? error.message : 'Spool couldn’t be reached. You’re still signed in.'; return paint(); }
    leave();
    app.status('Signed out. The notes on this device stay here.');
  };
  const stop = $('backupStop');
  $('backupEnd').onclick = async () => {
    const here = new Set((await device.list()).map(({id}) => id)), only = state.notes.filter(({id}) => !here.has(id)).length;
    $('backupLoss').textContent = 'This deletes '+(state.notes.length === 1 ? 'the note' : 'all '+count(state.notes.length))+' in your backup. '
      +(only ? count(only)+(only === 1 ? ' is' : ' are')+' not on this device and will be lost.' : 'The notes on this device stay.');
    stop.returnValue = '';
    stop.showModal();
  };
  stop.onclose = async () => {
    if (stop.returnValue !== 'end') return;
    try {
      const {account} = state;
      await call('backup',{method:'DELETE'});
      // They belong to no backup now, so a new one can take them.
      for (const {id, kept} of await device.list()) if (kept === account) await settle(id,{kept:undefined, sent:undefined});
      note({gone:recall().gone.filter(([, owner]) => owner !== account)});
      leave();
      app.status('Backup is off, and its notes are deleted.');
    } catch (error) { trouble = error.name === 'Refused' ? error.message : 'Spool couldn’t be reached. Your backup is still on.'; if ([401,409].includes(error.status)) await look(); paint(); }
  };

  // Opens the two ways to a story. False when nights can't run here, so there is only one.
  function offer() {
    if (told && !(night.available || night.on)) return false;
    paint(); stories.showModal();
    return true;
  }

  return {sync, changed, forget, related, offer, question:() => state.open && night.question, nights:async () => { await tonight(); return !!night.available; }, start:async () => {
      await look(); sync();
      if (state.available && !state.open && recall().account) app.status('Your backup is closed. Open it with your passkey to go on.');
    },
    // What deleting a note takes away.
    reach:item => !item.kept || item.kept !== recall().account ? 'here' : state.open ? 'both' : 'later'};
};
