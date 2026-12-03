'use strict';
const { Bot, InlineKeyboard } = require('grammy');
const core = require('./core');
const db = require('./db');

const OWNER = String(process.env.OWNER_ID || '');
const pending = new Map();
const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const money = (n) => Number(n || 0).toFixed(2);

let api = null;

function labelFor(key) {
  const u = core.getUser(key);
  if (u) return `${u.name || '—'} · ${key}`;
  const mail = (db.get().guestContacts || {})[key];
  return String(key).startsWith('guest_') ? `гость · ${mail || 'без email'}` : key;
}

function supportKb(key) {
  return new InlineKeyboard().text('✍️ Ответить', `s:${key}`).text('📄 История', `h:${key}`);
}

function pushAdmin(key, text) {
  const d = db.get();
  d.chats = d.chats || {};
  const c = d.chats[key] || { thread: [], unreadUser: 0, unreadAdmin: 0, last: 0 };
  c.thread.push({ t: Date.now(), from: 'admin', text: String(text).slice(0, 1000) });
  if (c.thread.length > 300) c.thread = c.thread.slice(-300);
  c.last = Date.now();
  c.unreadUser = (c.unreadUser || 0) + 1;
  c.unreadAdmin = 0;
  d.chats[key] = c;
  db.save();
}

async function notifySupport(key, text, email) {
  if (!api || !OWNER) return;
  if (email) {
    const d = db.get();
    d.guestContacts = d.guestContacts || {};
    d.guestContacts[key] = String(email).slice(0, 120);
    db.save();
  }
  const body = `<b>💬 Сообщение в поддержку</b>\n<b>${esc(labelFor(key))}</b>\n\n${esc(String(text).slice(0, 3000))}`;
  try {
    await api.sendMessage(OWNER, body, { parse_mode: 'HTML', reply_markup: supportKb(key) });
  } catch (e) { console.error('[support]', e.message); }
}

function parseDur(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return 0;
  if (/^\d+(:\d{1,2}){1,2}$/.test(s)) {
    let total = 0;
    for (const n of s.split(':')) total = total * 60 + Number(n);
    return total;
  }
  const k = { s: 1, 'с': 1, m: 60, 'м': 60, h: 3600, 'ч': 3600, d: 86400, 'д': 86400 };
  const re = /(\d+(?:[.,]\d+)?)([smhdсмчд]?)/g;
  let total = 0, any = false, m;
  while ((m = re.exec(s))) {
    any = true;
    total += Number(m[1].replace(',', '.')) * (k[m[2] || 's'] || 1);
  }
  if (!any) return 0;
  return Math.round(total);
}
function fmtDur(sec) {
  let s = Math.round(Number(sec) || 0);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const out = [];
  if (d) out.push(d + 'д');
  if (h) out.push(h + 'ч');
  if (m) out.push(m + 'мин');
  if (s) out.push(s + 'с');
  return out.join(' ') || '0с';
}
function shiftLine() {
  const sh = db.get().shift || {};
  const keys = Object.keys(sh);
  if (!keys.length) return 'Сдвигов нет — цены реальные.';
  return keys.map((x) => `${x}: ${sh[x].pct > 0 ? '+' : ''}${sh[x].pct}% за ${fmtDur(sh[x].sec)}`).join('\n');
}

function start() {
  const bot = new Bot(process.env.BOT_TOKEN);
  api = bot.api;

  bot.use(async (ctx, next) => {
    if (!OWNER) return ctx.reply('OWNER_ID не задан');
    if (String(ctx.from?.id) !== OWNER) {
      if (ctx.callbackQuery) return ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true });
      return ctx.reply('Нет доступа');
    }
    await next();
  });

  const menu = () => new InlineKeyboard()
    .text('Пользователи', 'm:0').row()
    .text('Цены', 'p:list').text('Сдвиг', 'p:list').row()
    .text('Рассылка', 'bc').row()
    .text('Адреса депозита', 'wa:list').row();

  bot.command('start', (ctx) => ctx.reply('Панель', { reply_markup: menu() }));
  bot.command('help', (ctx) => ctx.reply(
    '/start /users /prices /broadcast /reply <email> <текст>\n'
    + '/shift <тикер> <процент> <время> — поднять/опустить цену\n'
    + '   время в любом виде: 44m3s · 1h20m5s · 12:34 · 600 · 2d\n'
    + '   /shift BTC 5 44m3s · /shift ETH -3 1h · /shift BTC 0 — вернуть\n'
    + '/real <тикер|all> — вернуть реальную цену\n'
    + '/shifts — список активных сдвигов',
  ));

  bot.command('shift', (ctx) => {
    const a = String(ctx.match || '').trim().split(/\s+/).filter(Boolean);
    if (a.length < 2) return ctx.reply('Формат: /shift <тикер> <процент> <время>\n/shift BTC 5 44m3s\n/shift BTC -3 1h\n/shift BTC 0 — вернуть');
    const sym = a[0];
    const pct = Number(String(a[1]).replace(',', '.'));
    if (!Number.isFinite(pct)) return ctx.reply('Процент должен быть числом');
    if (!pct) {
      core.clearShift(sym);
      return ctx.reply(`${sym}: реальная цена`);
    }
    const sec = parseDur(a[2]);
    if (!sec) return ctx.reply('Не понял время. Примеры: 44m3s, 1h20m, 12:34, 600');
    core.setShift(sym, pct, sec);
    return ctx.reply(`${sym}: ${pct > 0 ? '+' : ''}${pct}% за ${fmtDur(sec)}. Держится до возврата.`);
  });

  bot.command('real', (ctx) => {
    const a = String(ctx.match || '').trim();
    core.resetPrice(!a || a.toLowerCase() === 'all' ? '' : a);
    return ctx.reply(a && a.toLowerCase() !== 'all' ? `${a}: реальная цена` : 'Все цены реальные');
  });

  bot.command('shifts', (ctx) => ctx.reply(shiftLine()));

  bot.command('reply', async (ctx) => {
    const m = String(ctx.match || '').trim().split(/\s+/);
    const em = m.shift();
    const txt = m.join(' ');
    if (!em || !txt) return ctx.reply('Формат: /reply <email> <текст>');
    try { pushAdmin(em, txt); return ctx.reply(`Отправлено → ${labelFor(em)}`); }
    catch (e) { return ctx.reply(`Ошибка: ${e.message}`); }
  });

  function list(ctx, page, edit) {
    const all = core.listUsers(), per = 8, sl = all.slice(page * per, page * per + per);
    const kb = new InlineKeyboard();
    sl.forEach((u, i) => {
      kb.text(`${u.email} · ${money(u.bal && u.bal.USDT)}`, `u:${u.email}`);
      if (i % 2) kb.row();
    });
    if (sl.length % 2) kb.row();
    if (page > 0) kb.text('‹', `m:${page - 1}`);
    if ((page + 1) * per < all.length) kb.text('›', `m:${page + 1}`);
    kb.row().text('Меню', 'menu');
    const t = `Пользователи (${all.length})`;
    return edit ? ctx.editMessageText(t, { reply_markup: kb }) : ctx.reply(t, { reply_markup: kb });
  }

  function card(em) {
    const u = core.getUser(em);
    if (!u) return null;
    const flags = [u.frozen ? 'ЗАМОРОЖЕН' : null, u.aml ? 'AML-ХОЛД' : null, u.kyc ? 'KYC ок' : 'KYC нет', u.verified ? 'почта ок' : 'почта нет'].filter(Boolean).join(' · ');
    const text = `<b>${esc(em)}</b>\nUSDT: <b>${money(u.bal && u.bal.USDT)}</b>\n${esc(flags)}\nзаявок: ${(u.wd || []).filter((w) => w.status === 'processing').length}`;
    const kb = new InlineKeyboard()
      .text('+ баланс', `b+:${em}`).text('− баланс', `b-:${em}`).row()
      .text(u.aml ? 'Снять AML' : 'AML-холд', `a:${em}`).row()
      .text('Подтвердить почту', `v:${em}`).row()
      .text('KYC одобрить', `k:approve:${em}`).text('KYC отказ', `k:reject:${em}`).row()
      .text(u.frozen ? 'Разморозить' : 'Заморозить', `k:${u.frozen ? 'unfreeze' : 'freeze'}:${em}`).row()
      .text('Выводы', `w:${em}`).text('Ответ в поддержку', `s:${em}`).row()
      .text('‹ список', 'm:0');
    return { text, kb };
  }
  const show = async (ctx, em) => {
    const c = card(em);
    if (!c) return ctx.editMessageText('Не найден');
    await ctx.editMessageText(c.text, { reply_markup: c.kb, parse_mode: 'HTML' });
  };

  bot.callbackQuery('menu', async (ctx) => { await ctx.answerCallbackQuery(); await ctx.editMessageText('Панель', { reply_markup: menu() }); });
  bot.callbackQuery(/^m:(\d+)$/, async (ctx) => { await ctx.answerCallbackQuery(); await list(ctx, +ctx.match[1], true); });
  bot.callbackQuery(/^u:(.+)$/, async (ctx) => { await ctx.answerCallbackQuery(); await show(ctx, ctx.match[1]); });
  bot.callbackQuery(/^b([+-]):(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'amount', em: ctx.match[2], dir: ctx.match[1] });
    await ctx.reply('Сумма в USDT:');
  });
  bot.callbackQuery(/^a:(.+)$/, async (ctx) => {
    const em = ctx.match[1], u = core.getUser(em);
    if (!u) return ctx.answerCallbackQuery({ text: 'Нет юзера' });
    try { u.aml ? core.admUnAML(em) : core.admAML(em); }
    catch (e) { return ctx.answerCallbackQuery({ text: e.message, show_alert: true }); }
    await ctx.answerCallbackQuery({ text: 'Готово' });
    await show(ctx, em);
  });
  bot.callbackQuery(/^v:(.+)$/, async (ctx) => {
    core.admVerify(ctx.match[1], true);
    await ctx.answerCallbackQuery({ text: 'Почта ок' });
    await show(ctx, ctx.match[1]);
  });
  bot.callbackQuery(/^k:(approve|reject|freeze|unfreeze):(.+)$/, async (ctx) => {
    const [, dec, em] = ctx.match;
    core.admKYC(em, dec === 'freeze' ? 'freeze' : 'approve');
    await ctx.answerCallbackQuery({ text: dec });
    await show(ctx, em);
  });
  bot.callbackQuery(/^w:(.+)$/, async (ctx) => {
    const em = ctx.match[1], u = core.getUser(em);
    const lst = ((u && u.wd) || []).filter((w) => w.status === 'processing').slice(0, 5);
    if (!lst.length) return ctx.answerCallbackQuery({ text: 'Активных заявок нет', show_alert: true });
    const kb = new InlineKeyboard();
    for (const w of lst) kb.text(`${w.amt} ${String(w.coin).split(' | ')[0]}`, `wd:1:${em}:${w.t}`).text('отказ', `wd:0:${em}:${w.t}`).row();
    kb.text('‹ карточка', `u:${em}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(`Выводы ${esc(em)}`, { reply_markup: kb });
  });
  bot.callbackQuery(/^wd:([01]):(.+):(\d+)$/, async (ctx) => {
    const [, ok, em, wdId] = ctx.match;
    try { core.admDecide(em, wdId, ok === '1'); await ctx.answerCallbackQuery({ text: ok === '1' ? 'Выплачено' : 'Отклонено' }); }
    catch (e) { await ctx.answerCallbackQuery({ text: e.message, show_alert: true }); }
    await show(ctx, em);
  });
  bot.callbackQuery(/^s:(.+)$/, async (ctx) => {
    const key = ctx.match[1];
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'support', em: key, label: labelFor(key) });
    await ctx.reply(`Текст ответа для ${esc(labelFor(key))}:\n/cancel — отмена`, { parse_mode: 'HTML' });
  });
  bot.callbackQuery(/^h:(.+)$/, async (ctx) => {
    const key = ctx.match[1];
    await ctx.answerCallbackQuery();
    const c = (db.get().chats || {})[key];
    const msgs = (c && c.thread) || [];
    if (!msgs.length) return ctx.reply('История пуста.', { reply_markup: supportKb(key) });
    let tail = msgs.slice(-15).map((m) => (m.from === 'user' ? '👤 ' : '🛡 ') + esc(String(m.text).slice(0, 400))).join('\n\n');
    if (tail.length > 3500) tail = tail.slice(-3500);
    await ctx.reply(`<b>${esc(labelFor(key))}</b>\n\n${tail}`, { parse_mode: 'HTML', reply_markup: supportKb(key) });
  });

  bot.callbackQuery('p:list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard();
    for (const s of Object.keys(db.get().prices)) kb.text(s, `p:set:${s}`).text('±%', `p:shift:${s}`).row();
    kb.text('↺ Вернуть все цены', 'p:reset').row();
    kb.text('Меню', 'menu');
    await ctx.editMessageText(`Цены — фикс или сдвиг\n\n${esc(shiftLine())}`, { reply_markup: kb });
  });
  bot.callbackQuery(/^p:set:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'price', sym: ctx.match[1] });
    await ctx.reply(`Новая цена ${ctx.match[1]}:`);
  });
  bot.callbackQuery(/^p:shift:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'shiftPct', sym: ctx.match[1] });
    await ctx.reply(`${ctx.match[1]} — процент сдвига (минус для понижения, 0 для возврата):`);
  });
  bot.callbackQuery('p:reset', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Все цены реальные' });
    core.resetPrice('');
    await ctx.editMessageText(`Цены — фикс или сдвиг\n\n${esc(shiftLine())}`, { reply_markup: new InlineKeyboard().text('Меню', 'menu') });
  });

  bot.callbackQuery('wa:list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const w = db.get().wallets, kb = new InlineKeyboard();
    for (const c of ['USDT', 'BTC', 'ETH', 'SOL', 'LTC']) {
      const a = w[c];
      kb.text(`${c}: ${a ? a.slice(0, 12) + '…' : 'не задан'}`, `wa:set:${c}`).row();
    }
    kb.text('Меню', 'menu');
    await ctx.editMessageText('Адреса депозита — нажми для замены', { reply_markup: kb });
  });
  bot.callbackQuery(/^wa:set:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'wallet', coin: ctx.match[1] });
    await ctx.reply(`Адрес для ${ctx.match[1]}:`);
  });
  bot.callbackQuery('bc', async (ctx) => {
    await ctx.answerCallbackQuery();
    pending.set(ctx.chat.id, { kind: 'bcTitle' });
    await ctx.reply('Заголовок рассылки:');
  });

  bot.on('message:text', async (ctx) => {
    const st = pending.get(ctx.chat.id);
    if (!st) return ctx.reply('/start');
    const txt = ctx.message.text.trim();
    if (txt === '/cancel') { pending.delete(ctx.chat.id); return ctx.reply('Отменено'); }
    try {
      if (st.kind === 'amount') {
        const n = Math.abs(Number(txt.replace(',', '.')));
        if (!n) return ctx.reply('Нужно число');
        pending.delete(ctx.chat.id);
        core.admCredit(st.em, 'USDT', st.dir === '+' ? n : -n, 'оператор');
        return ctx.reply(`Готово: ${st.dir}${n} USDT`);
      }
      if (st.kind === 'support') {
        pending.delete(ctx.chat.id);
        pushAdmin(st.em, txt);
        return ctx.reply(`Отправлено → ${st.label || st.em}`);
      }
      if (st.kind === 'price') { pending.delete(ctx.chat.id); core.setPrice(st.sym, Number(txt.replace(',', '.'))); return ctx.reply('Цена обновлена'); }
      if (st.kind === 'shiftPct') {
        const p = Number(txt.replace(',', '.'));
        if (!Number.isFinite(p)) return ctx.reply('Нужно число');
        if (!p) { pending.delete(ctx.chat.id); core.clearShift(st.sym); return ctx.reply(`${st.sym}: реальная цена`); }
        pending.set(ctx.chat.id, { kind: 'shiftDur', sym: st.sym, pct: p });
        return ctx.reply('За какой отрезок? Например 44m3s, 1h20m, 12:34 или 600 (секунд):');
      }
      if (st.kind === 'shiftDur') {
        const sec = parseDur(txt);
        if (!sec) return ctx.reply('Не понял время. Примеры: 44m3s, 1h20m, 12:34, 600');
        pending.delete(ctx.chat.id);
        core.setShift(st.sym, st.pct, sec);
        return ctx.reply(`${st.sym}: ${st.pct > 0 ? '+' : ''}${st.pct}% за ${fmtDur(sec)}. Держится до возврата.`);
      }
      if (st.kind === 'wallet') { pending.delete(ctx.chat.id); core.setWallet(st.coin, txt); return ctx.reply(`${st.coin}: адрес сохранён`); }
      if (st.kind === 'bcTitle') { pending.set(ctx.chat.id, { kind: 'bcBody', title: txt }); return ctx.reply('Текст:'); }
      if (st.kind === 'bcBody') { pending.delete(ctx.chat.id); core.admBroadcast(st.title, txt); return ctx.reply('Разослано'); }
    } catch (e) { ctx.reply(`Ошибка: ${e.message}`); }
  });

  bot.catch((e) => console.error('[bot]', e.message));
  return bot;
}
module.exports = { start, notifySupport };