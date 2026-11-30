import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

test('Cloudflare runtime persists lobbies, authenticates sockets, broadcasts chat and ends rooms', { timeout: 90000 }, async t => {
 const directory = await mkdtemp(path.join(os.tmpdir(), 'lobbywatch-cf-'));
 const portPicker = createServer(); portPicker.listen(0, '127.0.0.1'); await once(portPicker, 'listening'); const port = portPicker.address().port; await new Promise(resolve => portPicker.close(resolve));
 const base = 'http://127.0.0.1:' + port; let child; let output = ''; const sockets = [];
 function launch() {
  child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', directory], { detached: process.platform !== 'win32', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => output += chunk);
 }
 async function stop() { if (child && child.exitCode === null) { const stopped = once(child, 'exit'); if (process.platform === 'win32') await promisify(execFile)('taskkill', ['/PID', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGTERM'); await stopped; } }
 async function ready() { for (let i = 0; i < 160; i++) { if (child.exitCode !== null) throw new Error(output); try { if ((await fetch(base + '/api/config')).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 250)); } throw new Error('Wrangler did not become ready: ' + output); }
 t.after(async () => { sockets.forEach(ws => ws.close()); await stop(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
 async function request(route, data, session) { const response = await fetch(base + '/api/rooms' + route, { method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }); return { status: response.status, body: await response.json() }; }
 async function connect(code, session) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/rooms/' + code + '/socket', ['lobbywatch', 'session.' + session]); sockets.push(ws);
  const messages = []; const waiters = [];
  ws.addEventListener('message', event => { const message = event.data === 'pong' ? { type: 'pong' } : JSON.parse(event.data); messages.push(message); for (const waiter of [...waiters]) if (waiter.predicate(message)) { clearTimeout(waiter.timer); waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); } });
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  return { ws, wait(predicate) { const found = messages.find(predicate); if (found) return Promise.resolve(found); return new Promise((resolve, reject) => { const waiter = { predicate, resolve, timer: setTimeout(() => reject(new Error('Expected socket message was not received')), 5000) }; waiters.push(waiter); }); } };
 }
 launch(); await ready();
 assert.equal((await fetch(base)).status, 200);
 assert.equal((await (await fetch(base + '/api/config')).json()).realtime, true);
 const created = await request('', { name: 'Cloud party', displayName: 'Alex' }); assert.equal(created.status, 201);
 const { code, hostKey } = created.body;
 const host = (await request('/' + code + '/join', { name: 'Alex', hostKey })).body;
 const guest = (await request('/' + code + '/join', { name: 'Sam' })).body;
 const hostSocket = await connect(code, host.session); const guestSocket = await connect(code, guest.session);
 assert.equal((await guestSocket.wait(m => m.type === 'state')).room.hostHash, undefined);
 const badSocket = new WebSocket(base.replace('http:', 'ws:') + '/api/rooms/' + code + '/socket', ['lobbywatch', 'session.invalid']); sockets.push(badSocket);
 await new Promise((resolve, reject) => { badSocket.addEventListener('error', resolve, { once: true }); badSocket.addEventListener('open', () => reject(new Error('Unauthenticated socket accepted')), { once: true }); });
 assert.equal(host.room.allowGuestQueue, false);
 assert.equal((await request('/' + code + '/queue', { action: 'add', videoId: 'jNQXAC9IVRw' }, guest.session)).status, 403);
 assert.equal((await request('/' + code + '/settings', { allowGuestQueue: true }, guest.session)).status, 403);
 assert.equal((await request('/' + code + '/settings', { allowGuestQueue: true }, host.session)).status, 200);
 assert.equal((await request('/' + code + '/queue', { action: 'add', videoId: 'invalid' }, guest.session)).status, 400);
 const queued = await request('/' + code + '/queue', { action: 'add', videoId: 'jNQXAC9IVRw' }, guest.session);
 assert.equal(queued.body.queue[0].name, 'Sam');
 const itemId = queued.body.queue[0].id;
 assert.equal((await request('/' + code + '/queue', { action: 'play', id: itemId }, guest.session)).status, 403);
 const played = await request('/' + code + '/queue', { action: 'play', id: itemId }, host.session);
 assert.equal(played.body.videoId, 'jNQXAC9IVRw'); assert.equal(played.body.queue.length, 0);
 await request('/' + code + '/settings', { allowGuestQueue: false }, host.session);
 assert.equal((await request('/' + code + '/queue', { action: 'add', videoId: 'jNQXAC9IVRw' }, guest.session)).status, 403);
 for (const [creator, partner] of [['Husband', ' WIFE '], ['wife', 'husband']]) {
  const couple = (await request('', { name: 'Date night', displayName: creator })).body;
  const ordinary = (await request('/' + couple.code + '/join', { name: 'Friend' })).body;
  assert.equal(ordinary.room.romantic, false);
  const joined = (await request('/' + couple.code + '/join', { name: partner })).body;
  assert.equal(joined.room.romantic, true);
 }
 const playback = { videoId: 'jNQXAC9IVRw', playing: true, position: 20 };
 assert.equal((await request('/' + code + '/playback', playback, guest.session)).status, 403);
 assert.equal((await request('/' + code + '/end', {}, guest.session)).status, 403);
 assert.equal((await request('/' + code + '/playback', playback, host.session)).status, 200);
 assert.equal((await guestSocket.wait(m => m.room?.videoId === playback.videoId && m.room?.position === playback.position)).room.position, 20);
 await request('/' + code + '/chat', { text: 'Together on Cloudflare' }, guest.session);
 await hostSocket.wait(m => m.room?.messages.some(message => message.text === 'Together on Cloudflare'));
 guestSocket.ws.send('ping'); await guestSocket.wait(m => m.type === 'pong');
 const csrf = await fetch(base + '/api/rooms/' + code + '/end', { method: 'POST', headers: { Origin: 'https://other.example', Authorization: 'Bearer ' + host.session }, body: '{}' }); assert.equal(csrf.status, 403);
 hostSocket.ws.close(); guestSocket.ws.close(); await stop(); launch(); await ready();
 const restored = await request('/' + code, undefined, host.session); assert.equal(restored.status, 200); assert.equal(restored.body.messages.at(-1).text, 'Together on Cloudflare');
 const reconnected = await connect(code, guest.session);
 assert.equal((await request('/' + code + '/end', {}, host.session)).status, 200);
 await reconnected.wait(m => m.type === 'ended');
 assert.equal((await request('/' + code + '/join', { name: 'Late visitor' })).status, 410);
 await stop(); launch(); await ready();
 assert.equal((await request('/' + code, undefined, host.session)).status, 410);
});
