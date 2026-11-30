const $ = id => document.getElementById(id);
let current = null, state = null, player = null, ready = false, applyingUntil = 0, mode = 'create', poll = null, lastMessage = '', lastRevision = -1, toastTimer;
const prefs = JSON.parse(localStorage.getItem('lobbywatch-prefs') || '{}');
let saved = JSON.parse(localStorage.getItem('lobbywatch-session') || 'null');
function toast(text) { $('toast').textContent = text; $('toast').style.display = 'block'; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').style.display = 'none', 4500); }
async function api(path, data, session = current?.session) { const response = await fetch('/api/rooms' + path, { method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }); const result = await response.json(); if (!response.ok) { const error = new Error(result.error || 'Could not connect.'); error.status = response.status; throw error; } return result; }
function showDialog(nextMode, code = '') { mode = nextMode; $('dialogTitle').textContent = mode === 'create' ? 'Start something good.' : 'Your people are waiting.'; $('dialogSubtitle').textContent = mode === 'create' ? 'You bring the people. We’ll keep you in sync.' : 'Enter your name and the six-character lobby code.'; $('createFields').classList.toggle('hidden', mode !== 'create'); $('joinFields').classList.toggle('hidden', mode !== 'join'); $('lobbyName').required = mode === 'create'; $('joinCode').required = mode === 'join'; $('submitLobby').textContent = mode === 'create' ? 'Create lobby' : 'Join lobby'; $('displayName').value = prefs.name || ''; $('joinCode').value = code; $('formError').textContent = ''; $('lobbyDialog').showModal(); }
$('createHero').onclick = () => showDialog('create');
$('openJoin').onclick = $('joinChat').onclick = () => showDialog('join');
$('closeDialog').onclick = () => $('lobbyDialog').close();
$('joinCode').oninput = () => $('joinCode').value = $('joinCode').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
async function join(code, name, hostKey = '') { const result = await api('/' + code + '/join', { name, hostKey }); if (current) await api('/' + current.code + '/leave', {}).catch(() => {}); current = { code, name, hostKey, session: result.session, host: result.host }; saved = { code, name, hostKey }; localStorage.setItem('lobbywatch-session', JSON.stringify(saved)); history.replaceState({}, '', '?lobby=' + code); document.body.classList.add('in-room'); $('lobbyDialog').close(); ['lobbyInfo', 'members', 'leave', 'resync'].forEach(id => $(id).classList.remove('hidden')); $('hostControls').classList.toggle('hidden', !current.host); $('messageInput').disabled = $('sendMessage').disabled = false; $('roomStatus').textContent = current.host ? 'YOU’RE THE HOST' : 'WATCHING TOGETHER'; $('chatSubtitle').textContent = 'Same moment. Every reaction.'; $('chatFooter').textContent = 'Be kind. Enjoy the show.'; $('lobbyCode').textContent = code; $('openJoin').textContent = 'Switch lobby'; lastMessage = ''; lastRevision = -1; render(result.room); clearTimeout(poll); startLive(); }
$('lobbyForm').onsubmit = async event => { event.preventDefault(); $('submitLobby').disabled = true; $('formError').textContent = ''; try { const name = $('displayName').value.trim(); prefs.name = name; localStorage.setItem('lobbywatch-prefs', JSON.stringify(prefs)); if (mode === 'create') { const created = await api('', { name: $('lobbyName').value.trim(), displayName: name }); await join(created.code, name, created.hostKey); toast('Lobby created. Invite your people!'); } else { const code = $('joinCode').value.trim().toUpperCase(); await join(code, name, saved?.code === code && saved.name.trim().toLowerCase() === name.toLowerCase() ? saved.hostKey : ''); } } catch (e) { $('formError').textContent = e.message; } finally { $('submitLobby').disabled = false; } };
function lobbyEnded() { clearTimeout(poll); current = null; player?.pauseVideo?.(); localStorage.removeItem('lobbywatch-session'); location.replace('/?ended=1'); }
let socket = null, socketRetry = null, heartbeat = null, liveGeneration = 0;
const configPromise = fetch('/api/config').then(response => response.ok ? response.json() : { realtime: false }).catch(() => ({ realtime: false }));
async function startLive() {
 const generation = ++liveGeneration;
 clearTimeout(socketRetry); clearInterval(heartbeat); socket?.close(); socket = null;
 const config = await configPromise;
 if (generation !== liveGeneration || !current) return;
 if (!config.realtime) return schedulePoll();
 connectLive(generation);
}
function connectLive(generation) {
 if (!current || generation !== liveGeneration) return;
 const connection = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/rooms/${current.code}/socket`, ['lobbywatch', 'session.' + current.session]);
 socket = connection;
 connection.onopen = () => {
  if (generation !== liveGeneration) return connection.close();
  $('playbackLabel').textContent = '◉ Connected · Everyone watching together';
  clearInterval(heartbeat);
  heartbeat = setInterval(() => { if (connection.readyState === WebSocket.OPEN) connection.send('ping'); }, 25000);
 };
 connection.onmessage = event => {
  if (generation !== liveGeneration || !current || event.data === 'pong') return;
  try { const update = JSON.parse(event.data); if (update.type === 'ended') return lobbyEnded(); if (update.type === 'state') render(update.room); } catch { /* Ignore malformed network messages. */ }
 };
 connection.onclose = () => {
  if (generation !== liveGeneration || !current) return;
  clearInterval(heartbeat); $('playbackLabel').textContent = 'Reconnecting…';
  socketRetry = setTimeout(async () => {
   if (!current || generation !== liveGeneration) return;
   try { render(await api('/' + current.code)); connectLive(generation); }
   catch (error) {
    if (error.status === 410) return lobbyEnded();
    if (error.status === 401) { const restore = { ...current }; try { return await join(restore.code, restore.name, restore.hostKey); } catch (e) { if (e.status === 410) return lobbyEnded(); } }
    if (current && generation === liveGeneration) connectLive(generation);
   }
  }, 3000);
 };
}
// Correct guest drift locally without generating a network request every second.
setInterval(() => { if (current && state && socket?.readyState === WebSocket.OPEN) syncPlayer(state); }, 1000);
function schedulePoll() { poll = setTimeout(async () => { if (!current) return; try { render(await api('/' + current.code)); $('playbackLabel').textContent = '◉  Connected · Everyone watching together'; } catch (e) { if (e.status === 410) return lobbyEnded(); $('playbackLabel').textContent = 'Reconnecting…'; if (e.status === 401) { const restore = { ...current }; try { await join(restore.code, restore.name, restore.hostKey); return; } catch (error) { if (error.status === 410) return lobbyEnded(); } } } schedulePoll(); }, 1000); }
function render(room) { room.receivedAt = Date.now(); state = room; renderQueue(room); $('roomTitle').textContent = room.name; document.title = room.name + ' · LobbyWatch'; $('memberCount').textContent = room.members.length; $('members').textContent = room.members.map(m => m.name + (m.host ? ' ♛' : '')).join(' · '); $('hostLabel').textContent = 'Remote held by ' + room.hostName; const latest = room.messages.at(-1)?.id || 'empty'; if (latest !== lastMessage) { const area = $('messages'); const bottom = area.scrollHeight - area.scrollTop - area.clientHeight < 90; area.replaceChildren(); if (!room.messages.length) { const empty = document.createElement('div'); empty.className = 'chat-empty'; const title = document.createElement('h3'); title.textContent = 'You made it.'; const text = document.createElement('p'); text.textContent = 'Say hello. Your next shared moment starts here.'; empty.append(title, text); area.append(empty); } for (const m of room.messages) { const item = document.createElement('div'); item.className = 'message'; const head = document.createElement('div'); head.className = 'message-head'; const name = document.createElement('strong'); name.textContent = m.name; head.append(name); if (m.host) { const badge = document.createElement('small'); badge.textContent = 'HOST'; head.append(badge); } const time = document.createElement('time'); time.textContent = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); head.append(time); const text = document.createElement('p'); text.textContent = m.text; item.append(head, text); area.append(item); } if (bottom || lastMessage === '') area.scrollTop = area.scrollHeight; lastMessage = latest; } syncPlayer(room); }
let ytPromise;
function loadYouTube() { if (window.YT?.Player) return Promise.resolve(); if (!ytPromise) ytPromise = new Promise((resolve, reject) => { window.onYouTubeIframeAPIReady = resolve; const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; script.onerror = () => { ytPromise = null; reject(new Error('YouTube could not load. Check your connection and reload.')); }; document.head.append(script); }); return ytPromise; }
let creating = false;
async function syncPlayer(room, force = false) { if (!room.videoId) return; $('emptyStage').classList.add('hidden'); if (!player && !creating) { creating = true; try { await loadYouTube(); player = new window.YT.Player('player', { videoId: state.videoId, playerVars: { controls: current.host ? 1 : 0, playsinline: 1, rel: 0, origin: location.origin }, events: { onReady: () => { ready = true; syncPlayer(state, true); }, onStateChange: onPlayerChange, onAutoplayBlocked: () => $('enablePlayback').classList.remove('hidden'), onError: () => toast('This video cannot play here. The host can try another YouTube link.') } }); } catch (e) { toast(e.message); } finally { creating = false; } return; } if (!ready || !player?.getPlayerState) return; if (Date.now() < applyingUntil && !force) return; const elapsed = Math.max(0, (room.serverTime + Math.max(0, Date.now() - (room.receivedAt || Date.now())) - room.updatedAt) / 1000); const target = room.position + (room.playing ? elapsed : 0); const changed = player.getVideoData()?.video_id !== room.videoId; if (changed || force || (!current.host && (lastRevision !== room.revision || Math.abs(player.getCurrentTime() - target) > 2))) { applyingUntil = Date.now() + 700; if (changed) { player.cueVideoById({ videoId: room.videoId, startSeconds: target }); } else if (Math.abs(player.getCurrentTime() - target) > 1 || force) player.seekTo(target, true); if (room.playing) player.playVideo(); else player.pauseVideo(); } else if (!current.host) { const playing = player.getPlayerState() === 1; if (room.playing !== playing && ![3, -1].includes(player.getPlayerState())) { applyingUntil = Date.now() + 700; room.playing ? player.playVideo() : player.pauseVideo(); } } lastRevision = room.revision; }
async function publishPlayback(videoId, playing, position) { try { const updated = await api('/' + current.code + '/playback', { videoId, playing, position: Math.max(0, position) }); state = updated; lastRevision = updated.revision; render(updated); } catch (e) { toast(e.message); } }
function onPlayerChange(event) { if (!current?.host || Date.now() < applyingUntil || !ready || ![0, 1, 2].includes(event.data)) return; const videoId = player.getVideoData()?.video_id; if (videoId) publishPlayback(videoId, event.data === 1, player.getCurrentTime()); }
// Publish host seeks that do not emit a play/pause event.
let previousHostTime = null, previousHostTick = 0;
setInterval(() => { if (!current?.host || !ready || !state?.videoId || Date.now() < applyingUntil) { previousHostTime = null; return; } const now = Date.now(), time = player.getCurrentTime(); if (previousHostTime !== null) { const expected = previousHostTime + (player.getPlayerState() === 1 ? (now - previousHostTick) / 1000 : 0); if (Math.abs(time - expected) > 1.5) publishPlayback(state.videoId, player.getPlayerState() === 1, time); } previousHostTime = time; previousHostTick = now; }, 500);
function videoIdFrom(value) { if (/^[\w-]{11}$/.test(value)) return value; try { const url = new URL(value); const host = url.hostname.replace(/^www\./, ''); let id; if (host === 'youtu.be') id = url.pathname.split('/')[1]; else if (['youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)) id = url.searchParams.get('v') || url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1]; return /^[\w-]{11}$/.test(id || '') ? id : null; } catch { return null; } }
$('videoForm').onsubmit = async e => { e.preventDefault(); const id = videoIdFrom($('videoUrl').value.trim()); if (!id) return toast('Paste a valid YouTube video link or video ID.'); await publishPlayback(id, false, 0); $('videoUrl').value = ''; toast('Video loaded. Press play when everyone’s ready.'); };
$('togglePlay').onclick = async () => { if (!state?.videoId || !ready) return toast('Load a YouTube video first.'); const playing = player.getPlayerState() !== 1; applyingUntil = Date.now() + 700; playing ? player.playVideo() : player.pauseVideo(); await publishPlayback(state.videoId, playing, player.getCurrentTime()); };
$('seek').onclick = async () => { const time = Number($('seekTime').value); if (!ready || !state.videoId) return toast('Load a video first.'); if (!Number.isFinite(time) || time < 0 || time > 86400) return toast('Enter a valid time in seconds.'); applyingUntil = Date.now() + 700; player.seekTo(time, true); await publishPlayback(state.videoId, state.playing, time); };
$('resync').onclick = async () => { try { state = await api('/' + current.code); await syncPlayer(state, true); toast('Playback resynced.'); } catch (e) { toast(e.message); } };
$('enablePlayback').onclick = () => { player?.playVideo(); $('enablePlayback').classList.add('hidden'); if (state) syncPlayer(state, true); };
$('chatForm').onsubmit = async e => { e.preventDefault(); const text = $('messageInput').value.trim(); if (!text || !current) return; $('sendMessage').disabled = true; try { render(await api('/' + current.code + '/chat', { text })); $('messageInput').value = ''; $('messages').scrollTop = $('messages').scrollHeight; } catch (e) { toast(e.message); } finally { $('sendMessage').disabled = false; } };
$('copyInvite').onclick = async () => { const url = location.origin + '/?lobby=' + current.code; try { await navigator.clipboard.writeText(url); toast('Invite link copied.'); } catch { toast('Lobby code: ' + current.code); } };
$('leave').onclick = async () => { if (current) await api('/' + current.code + '/leave', {}).catch(() => {}); localStorage.removeItem('lobbywatch-session'); location.href = '/'; };
const endButton = document.createElement('button');
endButton.id = 'endLobby'; endButton.type = 'button'; endButton.className = 'button quiet'; endButton.textContent = 'End lobby';
endButton.style.color = '#ffb3a3'; endButton.style.marginTop = '14px';
$('hostControls').append(endButton);
endButton.onclick = async () => {
 if (!current?.host || !confirm('End this lobby for everyone? Playback and chat will close, and this invite will no longer work.')) return;
 endButton.disabled = true;
 try { await api('/' + current.code + '/end', {}); lobbyEnded(); }
 catch (e) { if (e.status === 410) return lobbyEnded(); toast(e.message); endButton.disabled = false; }
};
if (new URLSearchParams(location.search).has('ended')) { toast('The host ended the lobby. Create or join another to keep watching.'); history.replaceState({}, '', '/'); }
const requestedCode = new URLSearchParams(location.search).get('lobby')?.toUpperCase();
if (saved && (!requestedCode || requestedCode === saved.code)) join(saved.code, saved.name, saved.hostKey).catch(e => { if (e.status === 410) return lobbyEnded(); toast(e.message); showDialog('join', requestedCode || saved.code); });
else if (requestedCode) showDialog('join', requestedCode);

function renderQueue(room) {
 document.body.classList.toggle('romantic', !!room.romantic);
 $('roomStatus').textContent = room.romantic ? '♥ DATE NIGHT' : current.host ? 'YOU ARE THE HOST' : 'WATCHING TOGETHER';
 $('queuePanel').classList.remove('hidden');
 $('allowGuestQueue').checked = !!room.allowGuestQueue;
 $('queueForm').classList.toggle('hidden', !current.host && !room.allowGuestQueue);
 $('queueHint').textContent = room.allowGuestQueue ? 'Everyone can add a video. The host chooses what plays next.' : 'The host can enable guest submissions.';
 $('queueCount').textContent = (room.queue || []).length;
 const list = $('queueList'); list.replaceChildren();
 for (const item of room.queue || []) {
  const row = document.createElement('li');
  const link = document.createElement('a'); link.href = 'https://www.youtube.com/watch?v=' + item.videoId; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = item.videoId;
  const by = document.createElement('span'); by.textContent = 'Added by ' + item.name;
  row.append(link, by);
  if (current.host) for (const action of ['play', 'remove']) {
   const button = document.createElement('button'); button.type = 'button'; button.className = 'button quiet'; button.textContent = action === 'play' ? 'Play now' : 'Remove';
   button.onclick = async () => { button.disabled = true; try { render(await api('/' + current.code + '/queue', { action, id: item.id })); } catch (e) { toast(e.message); button.disabled = false; } };
   row.append(button);
  }
  list.append(row);
 }
}
$('allowGuestQueue').onchange = async event => {
 const checkbox = event.target; checkbox.disabled = true;
 try { render(await api('/' + current.code + '/settings', { allowGuestQueue: checkbox.checked })); }
 catch (e) { checkbox.checked = !!state.allowGuestQueue; toast(e.message); }
 finally { checkbox.disabled = false; }
};
$('queueForm').onsubmit = async event => {
 event.preventDefault(); const videoId = videoIdFrom($('queueUrl').value.trim());
 if (!videoId) return toast('Enter a valid YouTube video link.');
 const button = event.submitter; button.disabled = true;
 try { render(await api('/' + current.code + '/queue', { action: 'add', videoId })); $('queueUrl').value = ''; }
 catch (e) { toast(e.message); } finally { button.disabled = false; }
};
