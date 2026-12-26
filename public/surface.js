(() => {
  const root = document.documentElement;
  try { if (localStorage.getItem('spool-theme') === 'dark') root.dataset.theme = 'dark'; } catch {}
  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme');
    function label() {
      const dark = root.dataset.theme === 'dark';
      button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
      button.setAttribute('aria-label',button.title);
    }
    label();
    button.onclick = () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('spool-theme',root.dataset.theme); } catch {}
      label();
    };
    const privacy = document.querySelector('.tools details');
    const close = () => {
      if (!privacy?.open) return;
      if (privacy.contains(document.activeElement)) privacy.querySelector('summary').focus();
      privacy.open=false;
    };
    document.addEventListener('click', e => { if (!privacy?.contains(e.target)) close(); });
    document.addEventListener('keydown', e => { if (e.key==='Escape') close(); });
  });
})();
