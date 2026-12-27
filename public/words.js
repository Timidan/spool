'use strict';
// A transcript to read, tap and correct. Every passage is its own element, so words that arrive never touch the
// one being corrected, the cursor in it or an unfinished input method.
window.spoolWords = (() => {
  const clock = s => Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
  const MISSING = '…';
  // Long numbers and addresses come back masked. Say what was hidden in words.
  const readable = text => text.replace(/\[REDACTED: NUMBER\/PIN\]/g,'[number hidden]').replace(/\[REDACTED: ADDRESS\/ID\]/g,'[address hidden]');
  const joined = segments => segments.filter(part => part.text && !part.gap).map(part => part.text).join(' ');

  // `onseek(segment)` plays from a passage. `onedit()` runs after every correction. `before(segment, i)` may return
  // an element to put in front of a passage.
  function create(host, {onseek, onedit, before} = {}) {
    const parts = [];
    let editing = false;
    const partOf = target => parts.find(part => part.el === target.closest?.('.said'));

    function dress({el,data}) {
      const timed = onseek && Number.isFinite(data.start_s), at = timed ? ' at '+clock(data.start_s) : '';
      el.classList.toggle('gap',!!data.gap);
      el.hidden = !editing && !data.gap && !data.text;
      for (const name of ['role','tabindex','contenteditable','aria-label','title']) el.removeAttribute(name);
      if (editing) {
        el.setAttribute('contenteditable','plaintext-only');
        el.setAttribute('role','textbox');
        el.setAttribute('aria-label',(data.gap ? 'Missing words' : 'Words')+at);
      } else if (timed) {
        el.setAttribute('role','link');
        el.tabIndex = el === parts[0].el ? 0 : -1;   // one tab stop; the arrow keys move between passages
        el.title = 'Play from '+clock(data.start_s);
        if (data.gap) el.setAttribute('aria-label','Missing words'+at);
      }
    }
    function add(segments) {
      return segments.map(data => {
        const el = document.createElement('span'), lead = before?.(data,parts.length);
        el.className = 'said';
        el.textContent = data.gap ? MISSING : data.text;
        const part = {el,data};
        parts.push(part);
        if (lead) host.append(lead);
        host.append(el,' ');
        dress(part);
        return part;
      });
    }
    function edit(on) {
      editing = on;
      host.classList.toggle('editing',on);
      parts.forEach(dress);
    }
    // Follows playback. What has been said is in full ink, the rest waits.
    function at(time) {
      host.classList.toggle('playing',time != null);
      let now;
      for (const {el,data} of parts) {
        const here = time != null && time >= data.start_s && time < data.end_s;
        el.classList.toggle('past',time != null && time >= data.end_s);
        el.classList.toggle('now',here);
        if (here) now = el;
      }
      return now;
    }

    host.addEventListener('click',event => {
      const part = !editing && onseek && partOf(event.target);
      if (part && Number.isFinite(part.data.start_s) && getSelection().isCollapsed) onseek(part.data);
    });
    host.addEventListener('input',event => {
      const part = partOf(event.target);
      if (!part) return;
      const text = part.el.textContent;
      if (part.data.gap && text.trim() && text !== MISSING) { delete part.data.gap; part.el.classList.remove('gap'); }
      if (!part.data.gap) part.data.text = text;
      part.touched = true;
      onedit?.();
    });
    host.addEventListener('focusout',event => {
      const part = partOf(event.target);
      if (!part || !editing) return;
      const text = part.data.gap ? MISSING : part.data.text.replace(/\s+/g,' ').trim();
      if (!part.data.gap && part.data.text !== text) { part.data.text = text; onedit?.(); }
      if (part.el.textContent !== text) part.el.textContent = text;
    });
    host.addEventListener('keydown',event => {
      const part = partOf(event.target);
      if (!part || event.isComposing) return;
      if (!editing) {
        const step = {ArrowRight:1, ArrowDown:1, ArrowLeft:-1, ArrowUp:-1}[event.key], next = step && parts[parts.indexOf(part)+step];
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onseek?.(part.data); }
        else if (next) { event.preventDefault(); part.el.tabIndex = -1; next.el.tabIndex = 0; next.el.focus(); }
        return;
      }
      if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); part.el.blur(); return; }
      const caret = getSelection(), step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step || event.shiftKey || !caret.isCollapsed || !caret.rangeCount) return;
      // Each passage is a separate field, so the arrow keys have to be carried from one to the next.
      const range = caret.getRangeAt(0).cloneRange();
      range.selectNodeContents(part.el);
      if (step > 0) range.setStart(caret.focusNode,caret.focusOffset); else range.setEnd(caret.focusNode,caret.focusOffset);
      const next = parts[parts.indexOf(part)+step];
      if (range.toString() || !next?.el.isContentEditable) return;
      event.preventDefault();
      next.el.focus();
      caret.selectAllChildren(next.el);
      if (step > 0) caret.collapseToStart(); else caret.collapseToEnd();
    });
    return {add, edit, at, parts, segments:() => parts.map(part => part.data), text:() => joined(parts.map(part => part.data)),
      editing:() => editing, busy:() => host.contains(document.activeElement) && document.activeElement.isContentEditable};
  }
  return {create, clock, joined, readable};
})();
