import { romanticPair, queueAction } from '../room-features.mjs';
import { DurableObject } from 'cloudflare:workers';

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const token = () => crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
const hash = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
async function body(request) {
 if (Number(request.headers.get('Content-Length')) > 8192) fail(413, 'Request too large.');
 const reader = request.body?.getReader(); if (!reader) fail(400, 'Invalid JSON.');
 const chunks = []; let size = 0;
 while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 8192) { await reader.cancel(); fail(413, 'Request too large.'); } chunks.push(value); }
 const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
 try { const input = JSON.parse(new TextDecoder().decode(bytes)); if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Invalid JSON.'); return input; } catch { fail(400, 'Invalid JSON.'); }
}
function errorResponse(error) { if (!error.status) console.error(error); return json({ error: error.status ? error.message : 'Something went wrong. Please try again.' }, error.status || 500); }

export default {
 async fetch(request, env) {
  try {
   const url = new URL(request.url);
   if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
   const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
   if ((request.method === 'POST' || upgrade) && request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) fail(403, 'Origin not allowed.');
   if (url.pathname === '/api/config' && request.method === 'GET') return json({ realtime: true });
   if (url.pathname === '/api/rooms' && request.method === 'POST') {
    const input = await body(request);
    const name = clean(input.name, 48), hostName = clean(input.displayName, 24);
    if (!name || !hostName) fail(400, 'Enter a lobby name and your display name.');
    for (let attempt = 0; attempt < 5; attempt++) {
     const code = crypto.randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase();
     const stub = env.LOBBIES.get(env.LOBBIES.idFromName(code));
     const result = await stub.fetch(new Request('https://lobby.internal/create', { method: 'POST', body: JSON.stringify({ code, name, hostName }) }));
     if (result.status !== 409) return result;
    }
    fail(503, 'Please try creating your lobby again.');
   }
   const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|chat|playback|queue|settings|leave|end|socket))?$/);
   if (!match) fail(404, 'Lobby not found.');
   return env.LOBBIES.get(env.LOBBIES.idFromName(match[1])).fetch(request);
  } catch (error) { return errorResponse(error); }
 }
};

export class Lobby extends DurableObject {
 constructor(ctx, env) {
  super(ctx, env);
  this.rates = new Map();
  ctx.blockConcurrencyWhile(async () => { this.room = await ctx.storage.get('room'); this.sessions = await ctx.storage.get('sessions') || {}; });
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
 }
 limited(key, max, period = 60000) {
  const now = Date.now();
  for (const [id, entry] of this.rates) if (entry.until < now) this.rates.delete(id);
  const entry = this.rates.get(key);
  if (!entry) this.rates.set(key, { count: 1, until: now + period });
  else if (++entry.count > max) fail(429, 'Please slow down and try again shortly.');
 }
 snapshot() {
  const { hostHash, ...room } = this.room;
  const connected = new Set(this.ctx.getWebSockets().map(ws => ws.deserializeAttachment()?.session).filter(Boolean));
  return { ...room, serverTime: Date.now(), members: Object.entries(this.sessions).filter(([session, m]) => connected.has(session) || Date.now() - m.seen < 15000).map(([, m]) => ({ name: m.name, host: m.host })) };
 }
 broadcast() {
  const message = JSON.stringify(this.room?.endedAt ? { type: 'ended' } : { type: 'state', room: this.snapshot() });
  for (const ws of this.ctx.getWebSockets()) {
   const session = ws.deserializeAttachment()?.session;
   if (!session || !this.sessions[session]) continue;
   try { ws.send(message); if (this.room.endedAt) ws.close(1000, 'Lobby ended'); } catch { /* Disconnected sockets are removed by the runtime. */ }
  }
 }
 async save() { await this.ctx.storage.put({ room: this.room, sessions: this.sessions }); }
 fetch(request) {
  // Serialize read/modify/write operations, including asynchronous body parsing.
  return this.ctx.blockConcurrencyWhile(async () => { try { return await this.route(request); } catch (error) { return errorResponse(error); } });
 }
 async route(request) {
  const url = new URL(request.url);
  if (url.pathname === '/create') {
   if (this.room) return json({ error: 'Code already used.' }, 409);
   const { code, name, hostName } = await body(request); const hostKey = token();
   this.room = { code, name, hostName, hostHash: await hash(hostKey), videoId: '', playing: false, position: 0, updatedAt: Date.now(), revision: 0, messages: [], queue: [], allowGuestQueue: false, romantic: false };
   await this.save(); return json({ code, hostKey }, 201);
  }
  if (!this.room) fail(404, 'That lobby does not exist. Check the code and try again.');
  if (this.room.endedAt) fail(410, 'This lobby has ended. Start a new one to watch together again.');
  const action = url.pathname.split('/')[4];
  if (action === 'socket' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
   const protocols = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(p => p.trim());
   const session = protocols.find(p => p.startsWith('session.'))?.slice(8);
   if (!protocols.includes('lobbywatch') || !this.sessions[session]) fail(401, 'Please rejoin this lobby.');
   if (this.ctx.getWebSockets().length >= 100) fail(429, 'This lobby has reached its connection limit.');
   const [client, socket] = Object.values(new WebSocketPair());
   this.ctx.acceptWebSocket(socket);
   socket.serializeAttachment({ session });
   this.broadcast();
   // Authenticate in the handshake header, never in the URL or invite link.
   return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'lobbywatch' } });
  }
  if (action === 'join' && request.method === 'POST') {
   this.limited('join:' + request.headers.get('CF-Connecting-IP'), 60);
   const input = await body(request); const name = clean(input.name, 24); if (!name) fail(400, 'Enter your display name.');
   const connected = new Set(this.ctx.getWebSockets().map(ws => ws.deserializeAttachment()?.session));
   for (const [key, member] of Object.entries(this.sessions)) if (!connected.has(key) && Date.now() - member.seen > 86400000) delete this.sessions[key];
   if (Object.keys(this.sessions).length >= 500) fail(429, 'This lobby has reached its session limit.');
   const host = await hash(clean(input.hostKey, 200)) === this.room.hostHash; const session = token();
   this.sessions[session] = { name: host ? this.room.hostName : name, host, seen: Date.now() };
   if (!host && romanticPair(this.room.hostName, name)) this.room.romantic = true;
   await this.save(); this.broadcast(); return json({ session, host, room: this.snapshot() });
  }
  const session = request.headers.get('Authorization')?.replace(/^Bearer /, ''); const member = this.sessions[session];
  if (!member) fail(401, 'Please rejoin this lobby.'); member.seen = Date.now();
  if (!action && request.method === 'GET') return json(this.snapshot());
  if (request.method !== 'POST') fail(405, 'Method not allowed.');
  if (action === 'end') {
   if (!member.host) fail(403, 'Only the host can end this lobby.');
   this.room.endedAt = Date.now(); this.room.playing = false;
   await this.save(); this.broadcast(); this.sessions = {}; await this.save(); return json({ ok: true });
  }
  if (action === 'leave') {
   delete this.sessions[session];
   for (const ws of this.ctx.getWebSockets()) if (ws.deserializeAttachment()?.session === session) ws.close(1000, 'Left lobby');
   await this.save(); this.broadcast(); return json({ ok: true });
  }
  const input = await body(request);
  if (action === 'chat') {
   this.limited('chat:' + session, 20, 10000); const text = clean(input.text, 500); if (!text) fail(400, 'Write a message first.');
   this.room.messages.push({ id: token(), name: member.name, host: member.host, text, at: Date.now() }); this.room.messages = this.room.messages.slice(-150);
  } else if (action === 'settings') {
    if (!member.host) fail(403, 'Only the host can change lobby settings.');
    if (typeof input.allowGuestQueue !== 'boolean') fail(400, 'Invalid queue setting.');
    this.room.allowGuestQueue = input.allowGuestQueue;
   } else if (action === 'queue') {
    this.limited('queue:' + session, 30);
    queueAction(this.room, member, input, token, fail);
   } else if (action === 'playback') {
   if (!member.host) fail(403, 'Only the host can control playback.'); this.limited('playback:' + session, 120);
   if (typeof input.videoId !== 'string' || !/^[\w-]{11}$/.test(input.videoId) || typeof input.playing !== 'boolean' || !Number.isFinite(input.position) || input.position < 0 || input.position > 86400) fail(400, 'Invalid playback update.');
   Object.assign(this.room, { videoId: input.videoId, playing: input.playing, position: input.position, updatedAt: Date.now(), revision: this.room.revision + 1 });
  } else fail(404, 'Action not found.');
  await this.save(); this.broadcast(); return json(this.snapshot());
 }
 webSocketMessage(ws) { ws.close(1008, 'Use the authenticated HTTP endpoints for lobby actions.'); }
 webSocketClose(ws, code) { if (code === 1006) ws.close(); else ws.close(code >= 1000 && code < 5000 && ![1004, 1005, 1015].includes(code) ? code : 1000); this.broadcast(); }
 webSocketError(ws) { ws.close(1011, 'Connection error'); }
}
