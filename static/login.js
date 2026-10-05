(function () {
  'use strict';
  const f = document.getElementById('f'), msg = document.getElementById('msg');
  f.addEventListener('submit', async e => {
    e.preventDefault();
    msg.hidden = true;
    const b = f.querySelector('button'); b.disabled = true;
    try {
      const r = await fetch('/api/login', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: document.getElementById('em').value, password: document.getElementById('pw').value })
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { location.href = '/'; return; }
      msg.textContent = j.error || 'Could not sign in.'; msg.hidden = false;
    } catch (_) { msg.textContent = 'Could not reach the server. Try again.'; msg.hidden = false; }
    b.disabled = false;
  });
})();
