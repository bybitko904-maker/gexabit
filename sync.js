(function () {
  const KEY = 'gx_state', API = '';
  const STATE = { users: {}, user: null, chats: {}, settings: {}, prices: {}, shift: {}, wallets: {}, broadcast: null };
  const base = {}, chatBase = {};
  let timer = 0, sock = null, flushing = false, token = null, flushFail = 0;

  const hooks = { user: [], prices: [], shift: [], broadcast: [], chat: [], settings: [], ready: [] };

  const j = (v) => JSON.stringify(v === undefined ? null : v);
  const norm = (e) => String(e || '').trim().toLowerCase();
  const fire = (k, a, b) => { for (const f of hooks[k] || []) { try { f(a, b); } catch (e) { console.error(e); } } };
  const authHeaders = () => (token ? { Authorization: 'Bearer ' + token } : {});

  function cache() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        users: STATE.users, user: STATE.user, chats: STATE.chats,
        settings: STATE.settings, prices: STATE.prices, shift: STATE.shift,
        wallets: STATE.wallets, token,
      }));
    } catch (e) {}
  }

  function readCache() {
    try {
      const r = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!r) return;
      Object.assign(STATE, r);
      STATE.users = STATE.users || {};
      STATE.chats = STATE.chats || {};
      STATE.shift = STATE.shift || {};
      token = r.token || null;
      for (const em in STATE.users) base[em] = snap(STATE.users[em]);
      for (const em in STATE.chats) chatBase[em] = j(STATE.chats[em]);
    } catch (e) {}
  }

  function snap(u) { const o = {}; for (const k in u) o[k] = j(u[k]); return o; }

  function diffOf(u, b) {
    const p = {};
    for (const k in u) if (j(u[k]) !== b[k]) p[k] = u[k];
    for (const k in b) if (!(k in u)) p[k] = null;
    return p;
  }

  function saveDb() { if (timer) return; timer = setTimeout(flush, 200); }

  async function flush() {
    timer = 0;
    if (flushing) { saveDb(); return; }
    flushing = true;
    let failed = false;

    try {
      for (const em in STATE.users) {
        const b = base[em] || {};
        const p = diffOf(STATE.users[em], b);
        if (!Object.keys(p).length) continue;
        const r = await fetch(`${API}/api/user/${encodeURIComponent(em)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify(p),
        });
        if (r.ok) base[em] = snap(STATE.users[em]); else failed = true;
      }
      for (const em in STATE.chats) {
        const s = j(STATE.chats[em]);
        if (chatBase[em] === s) continue;
        const r = await fetch(`${API}/api/chat/${encodeURIComponent(em)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: s,
        });
        if (r.ok) chatBase[em] = s; else failed = true;
      }
      cache();
    } catch (e) {
      failed = true;
    } finally {
      flushing = false;
      if (failed) {
        flushFail = Math.min(flushFail + 1, 6);
        setTimeout(saveDb, 500 * flushFail * flushFail);
      } else {
        flushFail = 0;
      }
    }
  }

  function applyUser(u) {
    if (!u || !u.email) return;
    const em = norm(u.email);
    u.email = em;
    STATE.users[em] = u;
    base[em] = snap(u);
    cache();
    fire('user', u);
  }

  window.db = () => STATE;
  window.saveDb = saveDb;

  window.getUser = function () {
    if (!STATE.user) return null;
    const u = STATE.users[STATE.user];
    if (!u) return null;
    if (typeof normalize === 'function') normalize(u);
    return u;
  };

  window.setUser = function (u) {
    if (!u || !u.email) return u;
    u.email = norm(u.email);
    STATE.users[u.email] = u;
    STATE.user = u.email;
    cache();
    fire('user', u);
    saveDb();
    if (sock) sock.emit('sub', u.email);
    return u;
  };

  window.setUserRaw = function (u) {
    if (!u || !u.email) return u;
    u.email = norm(u.email);
    STATE.users[u.email] = u;
    cache();
    fire('user', u);
    saveDb();
    return u;
  };

  window.Sync = {
    get me() { return STATE.user; },
    state: STATE,

    on(k, f) { (hooks[k] || (hooks[k] = [])).push(f); },

    async boot() {
      const keepUser = STATE.user, keepToken = token;
      readCache();
      if (keepUser) STATE.user = keepUser;
      if (keepToken) token = keepToken;

      try {
        const r = await fetch(`${API}/api/state`, {
          cache: 'no-store',
          headers: { ...authHeaders() },
        });
        if (!r.ok) throw new Error('state ' + r.status);
        const s = await r.json();
        STATE.users = s.users || {};
        STATE.chats = s.chats || {};
        STATE.settings = s.settings || {};
        STATE.prices = s.prices || {};
        STATE.shift = s.shift || {};
        STATE.wallets = s.wallets || {};
        STATE.broadcast = s.broadcast || null;

        for (const em in STATE.users) base[em] = snap(STATE.users[em]);
        for (const em in STATE.chats) chatBase[em] = j(STATE.chats[em]);

        if (STATE.user && !STATE.users[STATE.user]) {
          STATE.user = null;
          token = null;
        }
        cache();
      } catch (e) {
        console.warn('boot:', e);
      }

      fire('prices', STATE.prices);
      fire('shift', STATE.shift);
      fire('settings', STATE.settings);
      fire('ready');
      this.connect();
    },

    connect() {
      if (sock || !window.io) return;
      sock = window.io();

      sock.on('connect', () => { if (STATE.user) sock.emit('sub', STATE.user); });
      sock.on('disconnect', () => {});
      sock.on('user', applyUser);
      sock.on('chat', (em, c) => {
        em = norm(em);
        STATE.chats[em] = c;
        chatBase[em] = j(c);
        cache();
        fire('chat', em, c);
      });
      sock.on('prices', (p) => { STATE.prices = p || {}; cache(); fire('prices', p); });
      sock.on('shift', (s) => { STATE.shift = s || {}; cache(); fire('shift', s); });
      sock.on('settings', (s) => { STATE.settings = s; cache(); fire('settings', s); });
      sock.on('broadcast', (b) => {
        if (!STATE.user) return;
        STATE.broadcast = b;
        cache();
        fire('broadcast', b);
      });
    },

    setMe(em) {
      STATE.user = em ? norm(em) : null;
      if (!em) token = null;
      cache();
      if (sock && STATE.user) sock.emit('sub', STATE.user);
    },

    chat(em) { return STATE.chats[norm(em)] || null; },

    async login(email, pw) {
      email = norm(email);
      const r = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, pw }),
      });

      let out = {};
      try { out = await r.json(); } catch (e) {}
      if (!r.ok) throw new Error(out.error || 'Неверная почта или пароль');
      if (!out.data || !out.data.email) throw new Error('Некорректный ответ сервера');

      token = out.data.token;
      await this.boot();
      this.setMe(out.data.email);

      const u = STATE.users[norm(out.data.email)];
      if (!u) throw new Error('Аккаунт не найден в состоянии сервера');
      if (typeof normalize === 'function') normalize(u);
      fire('user', u);
      return u;
    },

    async logout() {
      try { await fetch(`${API}/api/auth/logout`, { method: 'POST', headers: { ...authHeaders() } }); } catch (e) {}
      this.setMe(null);
    },

    admin(action, body) {
      return fetch(`${API}/api/admin/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-token': localStorage.getItem('gx_admin') || '',
          ...authHeaders(),
        },
        body: JSON.stringify(body || {}),
      }).then((r) => r.json());
    },
  };
})();