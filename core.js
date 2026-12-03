'use strict';
const crypto = require('crypto');
const db = require('./db');

const FEE = 0.001, MIN_WITHDRAW = 10, WITHDRAW_FEE = 1;
let bus = () => {};
function setBus(fn) { bus = fn; }

const now = () => Date.now();
const uid = () => crypto.randomBytes(9).toString('hex');
const r8 = (n) => Math.round(Number(n) * 1e8) / 1e8;
const assert = (c, m) => { if (!c) throw new Error(m); };

const getUser = (em) => db.get().users[em] || null;
const listUsers = () => Object.values(db.get().users).sort((a, b) => b.createdAt - a.createdAt);
const requireUser = (em) => { const u = getUser(em); assert(u, 'Пользователь не найден'); return u; };

function genRef() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}

function normalize(u) {
  u.bal = u.bal || {}; u.notifs = u.notifs || []; u.hist = u.hist || [];
  u.deposits = u.deposits || []; u.wd = u.wd || []; u.trades = u.trades || [];
  u.staked = u.staked || {}; u.stakeSince = u.stakeSince || {};
  u.orders = u.orders || []; u.positions = u.positions || []; u.posHist = u.posHist || [];
  if (typeof u.verified !== 'boolean') u.verified = false;
  if (typeof u.refCount !== 'number') u.refCount = 0;
  if (typeof u.refEarned !== 'number') u.refEarned = 0;
  if (typeof u.feesPaid !== 'number') u.feesPaid = 0;
  if (!u.refCode) u.refCode = genRef();
  return u;
}

function pushHist(u, msg) {
  u.hist = u.hist || [];
  u.hist.unshift({ t: now(), msg });
  if (u.hist.length > 200) u.hist.length = 200;
}
function notify(u, title, body, kind) {
  u.notifs = u.notifs || [];
  u.notifs.unshift({ t: now(), title, body, kind: kind || 'info', read: false });
  if (u.notifs.length > 80) u.notifs.length = 80;
}

function mergePatch(target, patch) {
  for (const k of Object.keys(patch || {})) {
    const v = patch[k];
    if (v === null) { delete target[k]; continue; }
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      Object.assign(target[k], v);
    } else target[k] = v;
  }
  return target;
}

function putUser(em, patch) {
  const e = String(em).trim().toLowerCase();
  let u = db.get().users[e];
  if (!u) u = db.get().users[e] = normalize({ email: e, createdAt: now(), bal: { USDT: 0 } });
  mergePatch(u, patch);
  u.email = e;
  u.updatedAt = now();
  db.save();
  bus('user', e, u);
  return u;
}

function login(em, pass) {
  const u = getUser(String(em || '').trim().toLowerCase());
  assert(u, 'Неверная почта или пароль');
  assert(u.pass === String(pass), 'Неверная почта или пароль');
  u.token = crypto.randomBytes(24).toString('hex');
  db.save();
  return { email: u.email, token: u.token, name: u.name };
}

function logout(token) {
  const d = db.get();
  for (const em in d.users) {
    if (d.users[em].token === token) {
      delete d.users[em].token;
      db.save();
      return true;
    }
  }
  return false;
}

function admCredit(em, coin, amount, note) {
  const u = requireUser(em);
  const amt = Number(amount);
  assert(Number.isFinite(amt) && amt !== 0, 'Сумма ≠ 0');
  coin = String(coin || 'USDT').toUpperCase();
  u.bal = u.bal || {};
  const cur = Number(u.bal[coin]) || 0;
  assert(amt > 0 || cur >= -amt, 'Баланс уйдёт в минус');
  u.bal[coin] = r8(cur + amt);
  if (u.bal[coin] <= 1e-10) delete u.bal[coin];
  if (amt > 0) {
    u.deposits = u.deposits || [];
    u.deposits.unshift({ t: now(), time: new Date().toLocaleString('en-GB'), coin, amt });
    pushHist(u, `Deposit credited: ${amt} ${coin}`);
    notify(u, 'Deposit credited', `+${amt} ${coin}`, 'money');
  } else {
    pushHist(u, `Admin debit: ${-amt} ${coin}`);
    notify(u, 'Balance debited', `${amt} ${coin}`, 'warn');
  }
  return putUser(em, { bal: u.bal, deposits: u.deposits, hist: u.hist, notifs: u.notifs });
}

function admAML(em) {
  const u = requireUser(em);
  const last = (u.deposits || [])[0];
  const coin = last ? last.coin : 'USDT';
  let total = 0;
  for (const c in u.bal || {}) total += (Number(u.bal[c]) || 0) * (db.get().prices[c + 'USDT'] || (c === 'USDT' ? 1 : 0));
  if (!total) total = Number(u.bal.USDT) || 0;
  const pr = db.get().prices[coin + 'USDT'] || 1;
  const amt = coin === 'USDT' ? total : total / pr;
  assert(amt > 0, 'Баланс пуст');
  pushHist(u, `AML check started, frozen: ${amt} ${coin}`);
  notify(u, 'AML check started', 'Assets are temporarily frozen. A repeat transaction is required.', 'warn');
  return putUser(em, {
    frozen: true,
    aml: { at: now(), coin, net: coin, addr: db.get().wallets[coin] || '—', amt, usd: total, dep: (last && last.time) || '', conf: '' },
    hist: u.hist, notifs: u.notifs,
  });
}

function admUnAML(em) {
  const u = requireUser(em);
  pushHist(u, 'AML hold removed, account unfrozen');
  notify(u, 'AML check passed', 'The hold is lifted. Trading and withdrawals are active again.', 'money');
  return putUser(em, { frozen: false, aml: null, hist: u.hist, notifs: u.notifs });
}

function admKYC(em, decision) {
  const u = requireUser(em);
  if (decision === 'freeze') {
    pushHist(u, 'Account frozen pending KYC');
    notify(u, 'Account frozen', 'Identity verification required.', 'warn');
    return putUser(em, { frozen: true, hist: u.hist, notifs: u.notifs });
  }
  pushHist(u, 'Verification approved');
  notify(u, 'Verification passed', 'Access fully restored.', 'money');
  return putUser(em, { frozen: false, kyc: true, kycReq: false, aml: null, hist: u.hist, notifs: u.notifs });
}

function admVerify(em, on) {
  const u = requireUser(em);
  if (on !== false) {
    pushHist(u, 'Email verified manually by admin');
    notify(u, 'Email confirmed', 'An operator confirmed the address.', 'info');
  } else {
    pushHist(u, 'Email verification reset by admin');
    notify(u, 'Email confirmation required', 'Confirm your email again.', 'warn');
  }
  return putUser(em, { verified: on !== false, hist: u.hist, notifs: u.notifs });
}

function admDecide(em, wdId, approve) {
  const u = requireUser(em);
  const x = (u.wd || []).find((w) => String(w.t) === String(wdId));
  assert(x, 'Заявка не найдена');
  assert(x.status === 'processing', 'Уже обработана');
  const coin = String(x.coin).split(' | ')[0];
  if (approve) {
    x.status = 'completed';
    pushHist(u, `Withdrawal completed: ${x.amt} ${coin}`);
    notify(u, 'Withdrawal completed', `${x.amt} ${coin} sent.`, 'money');
  } else {
    x.status = 'rejected';
    u.bal[coin] = r8((Number(u.bal[coin]) || 0) + x.amt + (x.fee || 0));
    pushHist(u, `Withdrawal rejected, refunded ${x.amt + (x.fee || 0)} ${coin}`);
    notify(u, 'Withdrawal rejected', 'Funds returned to your balance.', 'bad');
  }
  return putUser(em, { wd: u.wd, bal: u.bal, hist: u.hist, notifs: u.notifs });
}

function admBroadcast(title, body) {
  const b = { id: uid(), title: String(title || ''), body: String(body || ''), at: now() };
  assert(b.title && b.body, 'Нужны заголовок и текст');
  db.get().broadcast = b;
  db.save();
  bus('broadcast', b);
  return b;
}

function normSym(s) {
  let v = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  assert(v, 'Нужен тикер, например BTC');
  if (!v.endsWith('USDT')) v += 'USDT';
  return v;
}

function setPrice(symbol, price) {
  const sym = normSym(symbol);
  const p = Number(price);
  const d = db.get();
  d.shift = d.shift || {};
  if (!(p > 0)) { delete d.prices[sym]; delete d.shift[sym]; }
  else d.prices[sym] = r8(p);
  db.save();
  bus('prices', d.prices);
  bus('shift', d.shift);
  return d.prices;
}

function setShift(symbol, pct, seconds) {
  const sym = normSym(symbol);
  const p = Number(pct);
  const sec = Math.round(Number(seconds));
  assert(Number.isFinite(p), 'Процент должен быть числом');
  assert(Number.isFinite(sec) && sec >= 1 && sec <= 31536000, 'Период: от 1 секунды до года');
  const d = db.get();
  d.shift = d.shift || {};
  if (!p) delete d.shift[sym];
  else d.shift[sym] = { pct: r8(p), sec, at: now() };
  db.save();
  bus('shift', d.shift);
  return d.shift;
}

function clearShift(symbol) {
  const d = db.get();
  d.shift = d.shift || {};
  if (symbol) delete d.shift[normSym(symbol)];
  else d.shift = {};
  db.save();
  bus('shift', d.shift);
  return d.shift;
}

function resetPrice(symbol) {
  const d = db.get();
  d.shift = d.shift || {};
  if (symbol) {
    const sym = normSym(symbol);
    delete d.shift[sym];
    delete d.prices[sym];
  } else {
    d.shift = {};
    d.prices = {};
  }
  db.save();
  bus('prices', d.prices);
  bus('shift', d.shift);
  return { prices: d.prices, shift: d.shift };
}

function setSettings(patch) {
  db.get().settings = Object.assign(db.get().settings || {}, patch);
  db.save();
  bus('settings', db.get().settings);
  return db.get().settings;
}

function setWallet(coin, address) {
  assert(coin && address, 'Нужны сеть и адрес');
  db.get().wallets[String(coin)] = String(address);
  db.save();
  return db.get().wallets;
}

function chatPush(em, from, text) {
  const d = db.get();
  const c = d.chats[em] || { thread: [], unreadUser: 0, unreadAdmin: 0, last: 0 };
  c.thread.push({ t: now(), from, text: String(text).slice(0, 1000) });
  if (c.thread.length > 300) c.thread.length = 300;
  c.last = now();
  if (from === 'user') c.unreadAdmin = (c.unreadAdmin || 0) + 1;
  else c.unreadUser = (c.unreadUser || 0) + 1;
  d.chats[em] = c;
  db.save();
  bus('chat', em, c);
  return c;
}

function importUser(blob) {
  if (!blob || !blob.email) throw new Error('Пустой слепок');
  const em = String(blob.email).toLowerCase();
  if (db.get().users[em]) return db.get().users[em];
  const clean = Object.assign({}, blob);
  delete clean.holdings;
  clean.email = em;
  return putUser(em, clean);
}

function publicUser(u) {
  const o = Object.assign({}, u);
  delete o.pass;
  delete o.token;
  return o;
}

module.exports = {
  setBus, getUser, listUsers, putUser, normalize, login, logout, publicUser,
  admCredit, admAML, admUnAML, admKYC, admVerify, admDecide, admBroadcast,
  setPrice, setSettings, setWallet, chatPush, importUser, FEE,
  setShift, clearShift, resetPrice, normSym,
};