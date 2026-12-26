(() => {
  'use strict';

  const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

  function enhance(audio) {
    if (audio.nextElementSibling?.matches('.clip-transport')) return;
    const bar = document.createElement('div');
    bar.className = 'clip-transport';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', audio.getAttribute('aria-label') || 'Recording');
    bar.innerHTML = `
      <button type="button" aria-label="Play">
        <svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
          <path d="M6 4.6a1.6 1.6 0 0 1 2.4-1.4l12 7.4a1.65 1.65 0 0 1 0 2.8l-12 7.4A1.6 1.6 0 0 1 6 19.4Z"/>
          <rect x="5" y="4" width="5" height="16" rx="1.5"/>
          <rect x="14" y="4" width="5" height="16" rx="1.5"/>
        </svg>
      </button>
      <input type="range" min="0" step="any" value="0" aria-label="Playback position">
      <span></span>`;
    const [toggle, seek, readout] = bar.children;

    function update() {
      const at = audio.currentTime;
      const end = Number.isFinite(audio.duration) ? audio.duration : 0;
      const label = clock(at) + ' / ' + (end ? clock(end) : '–:––');
      if (readout.textContent !== label) readout.textContent = label;
      seek.disabled = !end;
      seek.max = end;
      seek.value = at;
      seek.setAttribute('aria-valuetext', label.replace(' / ', ' of '));
      seek.style.setProperty('--played', (end ? at / end * 100 : 0) + '%');
      toggle.setAttribute('aria-label', audio.paused || audio.ended ? 'Play' : 'Pause');
    }

    function fallback() {
      audio.classList.remove('clip-source');
      bar.hidden = true;
    }

    toggle.onclick = () => {
      if (audio.paused) audio.play().catch(error => {
        if (error.name !== 'AbortError') fallback();
      });
      else audio.pause();
    };
    seek.oninput = () => { audio.currentTime = seek.valueAsNumber; update(); };
    audio.addEventListener('play', () => {
      if (audio.paused) return;
      for (const other of document.querySelectorAll('audio[controls]')) {
        if (other !== audio && !other.paused) other.pause();
      }
    });
    audio.addEventListener('error', fallback);
    audio.addEventListener('loadstart', () => {
      audio.classList.add('clip-source');
      bar.hidden = false;
    });
    for (const event of ['play', 'pause', 'ended', 'emptied', 'durationchange', 'timeupdate']) {
      audio.addEventListener(event, update);
    }
    update();
    audio.after(bar);
    if (audio.error) fallback();
    else audio.classList.add('clip-source');
  }

  // The recorder appends individual takes and Studio replaces entire review rows.
  const selector = 'audio[controls]';
  document.querySelectorAll(selector).forEach(enhance);
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches(selector)) enhance(node);
      else node.querySelectorAll(selector).forEach(enhance);
    }
  }).observe(document.body, {childList: true, subtree: true});
})();
