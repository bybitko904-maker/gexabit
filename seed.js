'use strict';
require('dotenv').config();
const db = require('./db');
const core = require('./core');

db.load();
const em = String(process.argv[2] || 'test@gexabit.com').toLowerCase();
core.putUser(em, {
  name: 'Test User', pass: 'test1234',
  verified: true, kyc: true,
  bal: { USDT: 5000, BTC: 0.05 },
});
core.chatPush(em, 'user', 'Hello, testing support');
const u = core.getUser(em);
u.wd = [{ t: Date.now(), time: new Date().toLocaleString('en-GB'), coin: 'USDT | TRC20', amt: 50, fee: 1, addr: 'TXYZabcdefghijkmnopqrstuvwxyz123456', status: 'processing' }];
db.save();
console.log('seeded:', em, '| pass: test1234 | заявка на вывод создана');