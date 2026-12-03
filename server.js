'use strict';
require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const db = require('./db');
const core = require('./core');
const botModule = require('./bot');
const mail = require('./mail');

const PORT = Number(process.env.PORT || 8080);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

db.load();
const d0 = db.get();
d0.prices = d0.prices || {};
d0.chats = d0.chats || {};
d0.guestContacts = d0.guestContacts || {};
d0.shift = d0.shift || {};
db.save();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '14mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/sync.js', (_q, s) => s.sendFile(path.join(__dirname, 'sync.js')));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });

core.setBus((type, a, b) => {
  if (type === 'user') io.emit('user', core.publicUser(b));
  else if (type === 'prices') io.emit('prices', a);
  else if (type === 'shift') io.emit('shift', a);
  else if (type === 'broadcast') io.emit('broadcast', a);
  else if (type === 'chat') io.to(`c:${a}`).emit('chat', a, b);
  else if (type === 'settings') io.emit('settings', a);
});
io.on('connection', (s) => {
  s.on('sub', (em) => { if (em) s.join(`c:${em}`); });
});

const wrap = (fn) => (req, res) => {
  try { res.json({ ok: true, data: fn(req, res) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
};
const admin = (req, res, next) => {
  if (!ADMIN_TOKEN || req.headers['x-admin-token'] !== ADMIN_TOKEN) return res.status(403).json({ error: 'Нет доступа' });
  next();
};

const ipHits = new Map();
function ipLimit(ip, max, windowMs) {
  const now = Date.now();
  const rec = ipHits.get(ip) || { n: 0, until: now + windowMs };
  if (now > rec.until) { rec.n = 0; rec.until = now + windowMs; }
  rec.n += 1;
  ipHits.set(ip, rec);
  return rec.n <= max;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, r] of ipHits) if (now > r.until) ipHits.delete(ip);
}, 600000).unref();

app.get(['/api/state', '/api/state/:id'], (req, res) => {
  const d = db.get();
  const users = {};
  for (const em in d.users) users[em] = core.publicUser(d.users[em]);
  res.json({
    users,
    chats: d.chats || {},
    guestContacts: d.guestContacts || {},
    settings: d.settings || {},
    prices: d.prices || {},
    shift: d.shift || {},
    wallets: d.wallets || {},
    broadcast: d.broadcast || null,
  });
});

/* ---------- почта ---------- */
app.post('/api/auth/send-code', async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const mode = (req.body && req.body.mode) === 'register' ? 'register' : 'account';

  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ error: 'bad_email' });
  if (!ipLimit(req.ip, 12, 600000)) return res.status(429).json({ error: 'rate' });

  const d = db.get();
  if (mode === 'register' && d.users[email]) return res.status(400).json({ error: 'already_registered' });
  if (mode === 'account' && !d.users[email]) return res.status(400).json({ error: 'no_account' });

  try {
    const retryAfter = await mail.send(email, mode);
    res.json({ ok: true, data: { retryAfter } });
  } catch (e) {
    const status = e.code === 'auth' ? 401 : (e.code === 'cooldown' || e.code === 'rate') ? 429 : 502;
    res.status(status).json({ error: e.code || 'server', retryAfter: e.retryAfter });
  }
});

app.post('/api/auth/verify-code', (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const v = mail.verify(email, req.body && req.body.code);
  if (v.error) {
    const out = { error: v.error };
    if (v.left) out.left = v.left;
    return res.status(400).json(out);
  }

  const d = db.get();
  if (d.users[email] && !d.users[email].verified) core.putUser(email, { verified: true });
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (t) core.logout(t);
  res.json({ ok: true });
});

/* ---------- вход и данные ---------- */
app.post('/api/auth/login', wrap((req) => core.login(req.body.email, req.body.pw)));

app.post('/api/import', wrap((req) => core.importUser(req.body && req.body.blob)));

app.put('/api/user/:id', wrap((req) => core.putUser(decodeURIComponent(req.params.id), req.body)));

app.put('/api/chat/:id', wrap((req) => {
  const d = db.get();
  d.chats[req.params.id] = req.body;
  db.save();
  io.to(`c:${req.params.id}`).emit('chat', req.params.id, req.body);
  return d.chats[req.params.id];
}));

app.put('/api/settings', wrap((req) => core.setSettings(req.body)));
app.post('/api/chat/:id/message', wrap((req) => core.chatPush(req.params.id, 'user', req.body.text)));

app.post('/api/price/reset', wrap((req) => {
  const b = req.body || {};
  return core.resetPrice(b.all ? '' : b.symbol || '');
}));

app.post('/api/support/notify', async (req, res) => {
  const b = req.body || {};
  const key = String(b.key || '').trim();
  const text = String(b.text || '').trim();
  if (!key || !text) return res.status(400).json({ error: 'key/text обязательны' });
  if (b.email) {
    const d = db.get();
    d.guestContacts = d.guestContacts || {};
    d.guestContacts[key] = String(b.email).slice(0, 120);
    db.save();
  }
  await botModule.notifySupport(key, text.slice(0, 1000), b.email);
  res.json({ ok: true });
});

app.get('/api/support/thread', (req, res) => {
  const key = String(req.query.key || '');
  const c = (db.get().chats || {})[key];
  res.json({ ok: true, thread: (c && c.thread) || [], unreadUser: (c && c.unreadUser) || 0 });
});

const ROUTES = {
  credit: (b) => core.admCredit(b.email, b.coin, b.amount, b.note),
  aml: (b) => core.admAML(b.email),
  unaml: (b) => core.admUnAML(b.email),
  kyc: (b) => core.admKYC(b.email, b.decision),
  verify: (b) => core.admVerify(b.email, b.on),
  decide: (b) => core.admDecide(b.email, b.wdId, !!b.ok),
  broadcast: (b) => core.admBroadcast(b.title, b.body),
  price: (b) => core.setPrice(b.symbol, b.price),
  shift: (b) => core.setShift(b.symbol, b.pct, b.seconds),
  unshift: (b) => core.clearShift(b.symbol),
  resetprice: (b) => core.resetPrice(b.all ? '' : b.symbol || ''),
  wallet: (b) => core.setWallet(b.coin, b.address),
  chat: (b) => core.chatPush(b.email, 'admin', b.text),
  refpct: (b) => core.setSettings({ refPct: Number(b.value) }),
};
for (const [name, fn] of Object.entries(ROUTES)) app.post(`/api/admin/${name}`, admin, wrap((req) => fn(req.body)));

app.get('/api/admin/ping', admin, (_q, s) => s.json({ ok: true }));

server.listen(PORT, '127.0.0.1', () => console.log(`127.0.0.1:${PORT}`));
if (process.env.BOT_TOKEN && process.env.OWNER_ID) {
  botModule.start().start({ drop_pending_updates: true });
  console.log('bot: polling');
}