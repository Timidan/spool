'use strict';

// Each committed chunk and its new duration are one transaction. Even after
// an interrupted capture, the library can play the last complete checkpoint.
window.spoolDevice = (() => {
  let db, active, requestedPersistence;

  function open() {
    if (db) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('spool-device', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('library', {keyPath: 'id'});
        request.result.createObjectStore('audio');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        db = request.result;
        db.onversionchange = () => { db.close(); db = null; };
        resolve();
      };
    });
  }

  function transaction(mode, work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['library', 'audio'], mode);
      tx.onabort = () => reject(tx.error || new Error('Device storage unavailable.'));
      try {
        const result = work(tx.objectStore('library'), tx.objectStore('audio'));
        tx.oncomplete = () => resolve(result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  function wav(rate, chunks, size) {
    const header = new DataView(new ArrayBuffer(44));
    const tag = (offset, text) => [...text].forEach((c, i) => header.setUint8(offset + i, c.charCodeAt(0)));
    tag(0, 'RIFF'); header.setUint32(4, size + 36, true); tag(8, 'WAVEfmt ');
    header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
    header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true);
    header.setUint16(32, 2, true); header.setUint16(34, 16, true);
    tag(36, 'data'); header.setUint32(40, size, true);
    return new Blob([header, ...chunks], {type: 'audio/wav'});
  }

  const range = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
  // An open take grows every second. One that stopped growing was cut off, and its last checkpoint still plays.
  const growing = item => item.open && Date.now() - item.created - item.duration * 1000 < 5000;
  async function list() {
    const entries = await transaction('readonly', library => library.getAll());
    return entries.result.filter(item => item.id !== active?.meta?.id && !growing(item))
      .map(item => item.open ? {...item, interrupted: true} : item).sort((a, b) => b.created - a.created);
  }

  async function read(id) {
    const [entry, audio] = await transaction('readonly', (library, chunks) =>
      [library.get(id), chunks.getAll(range(id))]);
    const item = entry.result;
    if (!item) throw new Error('This recording is no longer on this device.');
    const blob = item.rate ? wav(item.rate, audio.result, item.bytes - 44) : new Blob(audio.result, {type: item.type});
    if (blob.size !== item.bytes) throw new Error('This recording is incomplete.');
    return blob;
  }

  function remove(id) {
    return transaction('readwrite', (library, chunks) => {
      library.delete(id);
      chunks.delete(range(id));
    });
  }

  function updateExisting(library, id, fields) {
    const item = library.get(id);
    item.onsuccess = () => { if (item.result) library.put(Object.assign(item.result, typeof fields === 'function' ? fields(item.result) : fields)); };
    return item;
  }

  async function update(id, fields) {
    const item = await transaction('readwrite', library => updateExisting(library, id, fields));
    if (!item.result) throw new Error('This recording is no longer on this device.');
    return item.result;
  }

  function append(meta, offset, data, sources) {
    if (!requestedPersistence) {
      requestedPersistence = true;
      navigator.storage?.persist?.().catch(() => {});
    }
    return transaction('readwrite', (library, chunks) => {
      if (offset) {
        // Preserve edits in other tabs and never recreate a deleted take.
        const previous = library.get(meta.id);
        previous.onsuccess = () => {
          if (!previous.result) library.transaction.abort();
          else library.put({...previous.result, duration: meta.duration, bytes: meta.bytes});
        };
      } else library.put(meta);
      chunks.add(data, [meta.id, offset]);
      for (const source of sources || []) {
        if (!source?.id || !source.transcript) continue;
        // Words that are already here, or that someone removed on purpose, are never replaced.
        const held = library.get(source.id);
        held.onsuccess = () => {
          const item = held.result;
          if (item?.kind === 'take' && !item.transcript && !item.edited) library.put({...item, transcript: source.transcript});
        };
      }
    });
  }

  async function save(kind, blob, options) {
    const {name, duration, created = Date.now(), language = 'auto', transcript, coverage, segments, sources} = options;
    // HTTP previews have IndexedDB and getRandomValues, but no randomUUID.
    const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
      n => n.toString(16).padStart(2,'0')).join('');
    const meta = {id, kind, name, created, duration, language,
      type: blob.type || (kind === 'story' ? 'audio/mpeg' : 'audio/wav'), bytes: blob.size};
    if (Number.isInteger(options.tint)) meta.tint = options.tint;
    if (transcript) meta.transcript = transcript;
    if (coverage) meta.coverage = coverage;
    if (Array.isArray(segments)) meta.segments = segments;
    if (kind === 'story' && options.made) meta.made = options.made;
    await append(meta, 0, await blob.arrayBuffer(), kind === 'story' ? sources : undefined);
    return meta;
  }

  // A note from the backup keeps its own ID. A note that is already here is never overwritten.
  const restore = async (meta, blob) => append(meta, 0, await blob.arrayBuffer());

  function checkpoint(t) {
    const offset = t.saved;
    if (offset === t.used) return;
    const data = t.pcm.slice(offset, t.used).buffer;
    const meta = t.meta = {...t.meta, duration: t.used / t.meta.rate, bytes: 44 + t.used * 2};
    t.saved = t.used;
    t.writes = t.writes.then(() => append(meta, offset, data));
    t.writes.catch(() => finish(t));
  }

  function release(t) {
    clearTimeout(t.limit);
    clearTimeout(t.flush);
    t.stream?.getTracks().forEach(track => track.stop());
    t.node?.port.close();
    t.context?.close().catch(() => {});
  }

  async function finish(t) {
    if (active !== t || t.done) return;
    t.done = true;
    release(t);
    if (!t.used) {
      active = null;
      return t.onError(new Error('No audio captured. Try recording again.'));
    }
    checkpoint(t);
    try {
      await t.writes;
    } catch (error) {
      active = null;
      return t.onError(error, wav(t.meta.rate, [t.pcm.subarray(0, t.used)], t.used * 2));
    }
    await update(t.meta.id, {open: undefined}).catch(() => {});
    active = null;
    t.onStop(t.meta, t.why || 'mic');
  }

  function stop(why = 'stop') {
    const t = active;
    if (!t || t.stopping || t.done) return;
    t.why = why;
    if (!t.node) { active = null; release(t); return; }
    t.stopping = true;
    t.stream.getTracks().forEach(track => track.stop());
    t.node.port.postMessage('flush');
    t.flush = setTimeout(() => finish(t), 350);
  }

  async function start({language = 'auto', tint, onLevel, onChunk, onStop, onError}) {
    if (active) throw new Error('A recording is already in progress.');
    if (!db) throw new Error('Open the device library before recording.');
    const t = active = {onStop, onError, used: 0, saved: 0, writes: Promise.resolve()};
    try {
      const listen = async options => {
        const ctx = t.context = new AudioContext(options);
        await ctx.resume();
        await ctx.audioWorklet.addModule('/record/capture.js');
        if (active !== t || document.hidden) throw new Error('Recording cancelled.');
        return ctx;
      };
      let ctx = await listen({sampleRate: 32000}), source;
      t.stream = await navigator.mediaDevices.getUserMedia({audio: true});
      if (active !== t || document.hidden) throw new Error('Recording cancelled.');
      try { source = ctx.createMediaStreamSource(t.stream); }
      catch {
        // Firefox only accepts a microphone at the rate the microphone runs at.
        ctx.close().catch(() => {});
        ctx = await listen();
        source = ctx.createMediaStreamSource(t.stream);
      }
      const node = t.node = new AudioWorkletNode(ctx, 'spool-capture',
        {numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit'});
      const created = Date.now(), rate = ctx.sampleRate;
      t.meta = {id: crypto.randomUUID(), created, kind: 'take', language, tint, rate, type: 'audio/wav', open: true,
        name: new Date(created).toLocaleString(undefined, {month: 'short', day: 'numeric',
          hour: 'numeric', minute: '2-digit', second: '2-digit'})};
      t.pcm = new Int16Array(rate * 90);
      node.port.onmessage = ({data}) => {
        if (active !== t || t.done) return;
        if (data === null) return finish(t);
        const chunk = data.subarray(0, t.pcm.length - t.used);
        t.pcm.set(chunk, t.used);
        t.used += chunk.length;
        if (t.used === t.pcm.length) { t.why = 'limit'; return finish(t); }
        if (t.used - t.saved >= rate) checkpoint(t);
        let peak = 0;
        for (const sample of chunk) peak = Math.max(peak, Math.abs(sample));
        onLevel?.(peak / 32768);
        try { onChunk?.(chunk, rate, peak / 32768); } catch {} // captions can never stop a recording
      };
      t.stream.getAudioTracks()[0].onended = node.onprocessorerror = () => finish(t);
      ctx.onstatechange = () => { if (ctx.state === 'interrupted') finish(t); };
      source.connect(node);
      t.limit = setTimeout(stop, 90000, 'limit');
    } catch (error) {
      release(t);
      if (active === t) active = null;
      throw error;
    }
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden) stop('hidden'); });
  window.addEventListener('pagehide', () => { if (active?.node) { active.why = 'hidden'; finish(active); } else stop('hidden'); });
  return {open, list, read, remove, update, restore, start, stop, recording: () => active?.meta,
    saveStory: (blob, options) => save('story', blob, options),
    saveTake: (blob, options) => save('take', blob, options)};
})();
