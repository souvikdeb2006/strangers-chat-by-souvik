'use strict';
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*'; // set to your site URL in production

const app = express();
app.set('trust proxy', 1); // Render sits behind a proxy
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: ALLOWED_ORIGIN },
  pingInterval: 20000,
  pingTimeout: 25000,
  maxHttpBufferSize: 1e4, // 10 KB per event: blocks huge payloads
});

app.use(express.static(path.join(__dirname, 'path.join(--dirname)')));
app.get('/healthz', (_req, res) => res.type('text').send('ok'));

/* ------------------------------------------------------------------ */
/* State (in memory. Run ONE instance, or add the Socket.io Redis      */
/* adapter if you scale horizontally)                                  */
/* ------------------------------------------------------------------ */
const users = new Map();      // socket.id -> user
const queue = new Set();      // socket ids currently searching (insertion ordered)
const reports = new Map();    // ip -> [timestamps]
const bans = new Map();       // ip -> banned until (ms)

const MAX_MSG = 500;
const RATE_LIMIT = { count: 6, windowMs: 4000 };
const BAN_AFTER = 3;          // reports within 1 hour
const BAN_MS = 60 * 60 * 1000;

const rid = () => crypto.randomBytes(5).toString('hex');
const getIp = (s) => (s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();

function cleanProfile(p) {
  p = p && typeof p === 'object' ? p : {};
  return {
    tags: (Array.isArray(p.tags) ? p.tags : []).slice(0, 5).map((t) => String(t).slice(0, 24)),
    lang: String(p.lang || 'Any').slice(0, 20),
    nick: String(p.nick || '').replace(/[<>]/g, '').trim().slice(0, 16),
    av: [...String(p.av || '')].slice(0, 2).join(''),
  };
}

function publicInfo(u, common) {
  return { id: u.pub, nick: u.nick, av: u.av, common };
}

/* ---------------------------- matching ----------------------------- */
function langOk(a, b) {
  return a.lang === 'Any' || b.lang === 'Any' || a.lang === b.lang;
}
function overlap(a, b) {
  return a.tags.filter((t) => b.tags.includes(t));
}

function tryMatch(sid) {
  const me = users.get(sid);
  if (!me || me.status !== 'searching') return;
  let best = null;
  let bestScore = -1;
  for (const oid of queue) {
    if (oid === sid) continue;
    const o = users.get(oid);
    if (!o || o.status !== 'searching') continue;
    if (!langOk(me, o)) continue;
    if (me.last === o.pub || o.last === me.pub) continue; // don't instantly re-pair
    const score = overlap(me, o).length;
    if (score > bestScore) { best = oid; bestScore = score; } // ties: longest waiting wins
  }
  if (!best) return;
  const other = users.get(best);
  queue.delete(sid);
  queue.delete(best);
  me.status = other.status = 'chatting';
  me.partner = best;
  other.partner = sid;
  const common = overlap(me, other);
  io.to(sid).emit('matched', publicInfo(other, common));
  io.to(best).emit('matched', publicInfo(me, common));
}

function leaveChat(sid, notify = true) {
  const u = users.get(sid);
  if (!u) return;
  queue.delete(sid);
  if (u.partner) {
    const p = users.get(u.partner);
    if (p) {
      p.partner = null;
      p.status = 'idle';
      p.last = u.pub;
      if (notify) io.to(u.partner).emit('partner-left');
    }
    u.last = p ? p.pub : u.last;
  }
  u.partner = null;
  u.status = 'idle';
}

/* ----------------------------- sockets ----------------------------- */
io.on('connection', (socket) => {
  const ip = getIp(socket);
  if ((bans.get(ip) || 0) > Date.now()) {
    socket.emit('banned', 'You are temporarily blocked because of multiple reports.');
    return socket.disconnect(true);
  }

  const user = {
    pub: rid(), ip, status: 'idle', partner: null, last: null,
    tags: [], lang: 'Any', nick: '', av: '', sent: [],
  };
  users.set(socket.id, user);
  socket.emit('hello', { online: users.size });

  socket.on('search', (profile) => {
    leaveChat(socket.id);
    Object.assign(user, cleanProfile(profile));
    user.status = 'searching';
    queue.add(socket.id);
    tryMatch(socket.id);
    // Also let others re-check: a newcomer might fit someone who was waiting
    for (const id of queue) if (id !== socket.id) tryMatch(id);
  });

  socket.on('cancel', () => {
    queue.delete(socket.id);
    if (user.status === 'searching') user.status = 'idle';
  });

  socket.on('message', (text) => {
    if (user.status !== 'chatting' || !user.partner) return;
    if (typeof text !== 'string') return;
    text = text.trim().slice(0, MAX_MSG);
    if (!text) return;
    const now = Date.now();
    user.sent = user.sent.filter((t) => now - t < RATE_LIMIT.windowMs);
    if (user.sent.length >= RATE_LIMIT.count) return socket.emit('notice', 'Slow down a little 🙂');
    user.sent.push(now);
    io.to(user.partner).emit('msg', { text, ts: now });
  });

  socket.on('typing', () => {
    if (user.status === 'chatting' && user.partner) io.to(user.partner).emit('typing');
  });

  socket.on('leave', () => leaveChat(socket.id));

  socket.on('report', () => {
    const p = user.partner && users.get(user.partner);
    if (!p) return;
    const now = Date.now();
    const list = (reports.get(p.ip) || []).filter((t) => now - t < BAN_MS);
    list.push(now);
    reports.set(p.ip, list);
    console.log(`[report] ${p.pub} reported by ${user.pub} (${list.length} in last hour)`);
    if (list.length >= BAN_AFTER) {
      bans.set(p.ip, now + BAN_MS);
      io.to(user.partner).emit('banned', 'You are temporarily blocked because of multiple reports.');
      io.sockets.sockets.get(user.partner)?.disconnect(true);
    }
  });

  socket.on('disconnect', () => {
    leaveChat(socket.id);
    users.delete(socket.id);
  });
});

/* ------------------------------ stats ------------------------------ */
let lastStats = '';
setInterval(() => {
  let searching = 0, chatting = 0;
  for (const u of users.values()) {
    if (u.status === 'searching') searching++;
    if (u.status === 'chatting') chatting++;
  }
  const stats = { online: users.size, searching, chats: Math.floor(chatting / 2) };
  const json = JSON.stringify(stats);
  if (json !== lastStats) { lastStats = json; io.emit('stats', stats); }
}, 1500);

setInterval(() => { // tidy old bans/reports
  const now = Date.now();
  for (const [ip, t] of bans) if (t < now) bans.delete(ip);
  for (const [ip, l] of reports) if (!l.some((t) => now - t < BAN_MS)) reports.delete(ip);
}, 10 * 60 * 1000);

server.listen(PORT, () => console.log(`Stranger server running on port ${PORT}`));
