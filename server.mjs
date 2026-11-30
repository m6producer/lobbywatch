import { romanticPair, queueAction } from './room-features.mjs';
import http from 'node:http';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(root, '.data');
await mkdir(dataDir, { recursive: true });
let rooms = {};
try { rooms = JSON.parse(await readFile(path.join(dataDir, 'rooms.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
let writes = Promise.resolve();
function save() { const snapshot = JSON.stringify(rooms); writes = writes.catch(() => {}).then(async () => { await writeFile(path.join(dataDir, 'rooms.tmp'), snapshot); await rename(path.join(dataDir, 'rooms.tmp'), path.join(dataDir, 'rooms.json')); }); return writes; }
const members = new Map();
const rates = new Map();
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(24).toString('hex');
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
function publicRoom(room) { const now = Date.now(); return { code: room.code, name: room.name, hostName: room.hostName, videoId: room.videoId, playing: room.playing, position: room.position, updatedAt: room.updatedAt, revision: room.revision, serverTime: now, messages: room.messages, queue: room.queue || [], allowGuestQueue: !!room.allowGuestQueue, romantic: !!room.romantic, members: [...members.values()].filter(m => m.code === room.code && now - m.seen < 15000).map(m => ({ name: m.name, host: m.host })) }; }
async function body(req) { let text = ''; for await (const chunk of req) { text += chunk; if (text.length > 8192) fail(413, 'Request too large.'); } try { return JSON.parse(text); } catch { fail(400, 'Invalid JSON.'); } }
function limited(key, max, window = 60000) { const now = Date.now(); const entry = rates.get(key); if (!entry || now > entry.until) { rates.set(key, { count: 1, until: now + window }); return; } if (++entry.count > max) fail(429, 'Please slow down and try again shortly.'); }
setInterval(() => { const now = Date.now(); for (const [key, entry] of members) if (now - entry.seen > 86400000) members.delete(key); for (const [key, entry] of rates) if (entry.until < now) rates.delete(key); }, 60000).unref();

export const server = http.createServer(async (req, res) => {
 try {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (url.pathname.startsWith('/api/')) {
   if (url.pathname === '/api/config' && req.method === 'GET') return json(res, 200, { realtime: false });
   if (req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail(403, 'Origin not allowed.');
   const ip = req.socket.remoteAddress;
   if (url.pathname === '/api/rooms' && req.method === 'POST') {
    limited('create:' + ip, 12);
    const input = await body(req); const name = clean(input.name, 48); const hostName = clean(input.displayName, 24);
    if (!name || !hostName) fail(400, 'Enter a lobby name and your display name.');
    const hostKey = token(); let code; do { code = randomBytes(4).toString('hex').slice(0, 6).toUpperCase(); } while (rooms[code]);
    rooms[code] = { code, name, hostName, hostHash: hash(hostKey), videoId: '', playing: false, position: 0, updatedAt: Date.now(), revision: 0, messages: [], queue: [], allowGuestQueue: false, romantic: false };
    await save(); return json(res, 201, { code, hostKey });
   }
   const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|chat|playback|queue|settings|leave|end))?$/);
   if (!match) fail(404, 'Lobby not found.');
   const [, code, action] = match; const room = rooms[code]; if (!room) fail(404, 'That lobby does not exist. Check the code and try again.');
   if (room.endedAt) fail(410, 'This lobby has ended. Start a new one to watch together again.');
   if (action === 'join' && req.method === 'POST') {
    limited('join:' + ip, 60); const input = await body(req); const name = clean(input.name, 24); if (!name) fail(400, 'Enter your display name.');
    const session = token(); const supplied = hash(clean(input.hostKey, 100)); const host = timingSafeEqual(Buffer.from(supplied), Buffer.from(room.hostHash));
    members.set(session, { code, name: host ? room.hostName : name, host, seen: Date.now() }); if (!host && romanticPair(room.hostName, name)) { room.romantic = true; await save(); } return json(res, 200, { session, host, room: publicRoom(room) });
   }
   const session = req.headers.authorization?.replace(/^Bearer /, ''); const member = members.get(session);
   if (!member || member.code !== code) fail(401, 'Please rejoin this lobby.'); member.seen = Date.now();
   if (!action && req.method === 'GET') return json(res, 200, publicRoom(room));
   if (req.method !== 'POST') fail(405, 'Method not allowed.');
   if (action === 'end') {
    if (!member.host) fail(403, 'Only the host can end this lobby.');
    room.endedAt = Date.now(); room.playing = false;
    await save();
    for (const [key, entry] of members) if (entry.code === code) members.delete(key);
    return json(res, 200, { ok: true });
   }
   if (action === 'leave') { members.delete(session); return json(res, 200, { ok: true }); }
   const input = await body(req);
   if (action === 'chat') {
    limited('chat:' + session, 20, 10000); const text = clean(input.text, 500); if (!text) fail(400, 'Write a message first.');
    room.messages.push({ id: token(), name: member.name, host: member.host, text, at: Date.now() }); room.messages = room.messages.slice(-150);
   } else if (action === 'settings') {
    if (!member.host) fail(403, 'Only the host can change lobby settings.');
    if (typeof input.allowGuestQueue !== 'boolean') fail(400, 'Invalid queue setting.');
    room.allowGuestQueue = input.allowGuestQueue;
   } else if (action === 'queue') {
    limited('queue:' + session, 30);
    queueAction(room, member, input, token, fail);
   } else if (action === 'playback') {
    if (!member.host) fail(403, 'Only the host can control playback.');
    limited('playback:' + session, 120);
    if (typeof input.videoId !== 'string' || !/^[\w-]{11}$/.test(input.videoId) || typeof input.playing !== 'boolean' || !Number.isFinite(input.position) || input.position < 0 || input.position > 86400) fail(400, 'Invalid playback update.');
    Object.assign(room, { videoId: input.videoId, playing: input.playing, position: input.position, updatedAt: Date.now(), revision: room.revision + 1 });
   } else fail(404, 'Action not found.');
   await save(); return json(res, 200, publicRoom(room));
  }
  const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
  const file = files[url.pathname]; if (!file) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': file[1] }); res.end(await readFile(path.join(root, 'public', file[0])));
 } catch (error) { if (!error.status) console.error(error); json(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong. Please try again.' }); }
});
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => console.log(`LobbyWatch ready at http://localhost:${server.address().port}`));
