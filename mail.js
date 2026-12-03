'use strict';
const crypto = require('crypto');

const KEY = String(process.env.BREVO_API_KEY || '').trim();
const FROM = String(process.env.MAIL_FROM || 'noreply@gexabit.com').trim();
const FROM_NAME = String(process.env.MAIL_FROM_NAME || 'GexaBit').trim();
const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

const TTL = 10 * 60000;
const COOLDOWN = 60000;
const TRIES = 5;
const codes = new Map();

class MailError extends Error {
  constructor(code, retryAfter) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const configured = () => !!KEY;

function body(code, email) {
  const html =
    '<div style="font:16px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:520px">' +
    '<p style="font-size:13px;letter-spacing:2px;color:#02a86d;font-weight:700;margin:0 0 18px">GEXABIT</p>' +
    '<p style="margin:0 0 12px">Код подтверждения:</p>' +
    '<p style="font:700 32px/1.2 ui-monospace,monospace;letter-spacing:9px;margin:0 0 18px;color:#111">' + code + '</p>' +
    '<p style="color:#666;font-size:13px;margin:0 0 6px">Код действует 10 минут.</p>' +
    '<p style="color:#999;font-size:12px;margin:0">Если вы не запрашивали код — проигнорируйте письмо. Адрес: ' + email + '</p>' +
    '</div>';

  const text =
    'Ваш код подтверждения: ' + code + '\n\n' +
    'Код действует 10 минут. Если вы не запрашивали код — проигнорируйте письмо.\n' +
    'GexaBit · gexabit.com';

  return { html, text };
}

async function send(email, mode) {
  const prev = codes.get(email);
  if (prev && Date.now() - prev.sent < COOLDOWN) {
    throw new MailError('cooldown', Math.ceil((COOLDOWN - (Date.now() - prev.sent)) / 1000));
  }

  const code = String(100000 + crypto.randomInt(900000));
  codes.set(email, { code, exp: Date.now() + TTL, tries: TRIES, mode, sent: Date.now() });

  if (!KEY) {
    console.warn('[mail] BREVO_API_KEY не задан, код для ' + email + ': ' + code);
    return 60;
  }

  const { html, text } = body(code, email);

  let r;
  try {
    r = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': KEY,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { email: FROM, name: FROM_NAME },
        to: [{ email }],
        replyTo: { email: FROM, name: FROM_NAME },
        subject: 'GexaBit · код подтверждения: ' + code,
        htmlContent: html,
        textContent: text,
        tags: ['confirm-code'],
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    console.error('[mail] network:', e.message);
    throw new MailError('server');
  }

  if (!r.ok) {
    let detail = '';
    try { detail = await r.text(); } catch (e) {}
    console.error('[mail] brevo ' + r.status + ': ' + detail.slice(0, 400));
    if (r.status === 401 || r.status === 403) throw new MailError('auth');
    if (r.status === 429) throw new MailError('rate', 60);
    throw new MailError('server');
  }

  return 60;
}

function verify(email, input) {
  const c = codes.get(email);
  if (!c) return { error: 'missing' };
  if (Date.now() > c.exp) {
    codes.delete(email);
    return { error: 'expired' };
  }
  if (c.code !== String(input || '').trim()) {
    c.tries -= 1;
    if (c.tries <= 0) {
      codes.delete(email);
      return { error: 'attempts' };
    }
    return { error: 'wrong', left: c.tries };
  }
  codes.delete(email);
  return { error: null };
}

setInterval(() => {
  const now = Date.now();
  for (const [e, c] of codes) if (c.exp < now) codes.delete(e);
}, 300000).unref();

module.exports = { send, verify, configured };