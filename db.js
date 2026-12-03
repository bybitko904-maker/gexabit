'use strict';
const fs = require('fs');
const path = require('path');

const FILE = process.env.DB_FILE || path.join(__dirname, 'db.json');
const EMPTY = { users: {}, prices: {}, chats: {}, settings: {}, wallets: {}, shift: {}, broadcast: null };

let data = JSON.parse(JSON.stringify(EMPTY));
let queue = Promise.resolve();

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    data = Object.assign(JSON.parse(JSON.stringify(EMPTY)), parsed);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[db] load:', e.message);
  }
  for (const k of ['users', 'prices', 'chats', 'settings', 'wallets', 'shift']) data[k] = data[k] || {};
  return data;
}

function get() { return data; }

function save() {
  const snap = JSON.stringify(data, null, 2);
  queue = queue
    .then(async () => {
      const tmp = `${FILE}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, snap);
      await fs.promises.rename(tmp, FILE);
    })
    .catch((e) => console.error('[db] save:', e.message));
  return queue;
}

module.exports = { load, get, save, FILE };