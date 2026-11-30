import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
for (const [creator, joining, expectedKey] of [['husband', 'wife', ''], ['wife', 'husband', ''], ['husband', 'Husband', 'host-secret']]) {
 test(`joining as ${joining} from ${creator}'s browser uses the correct role`, async () => {
  const nodes = new Map();
  function element() {
   const classes = new Set();
   return { value: '', style: {}, append() {}, replaceChildren() {}, showModal() {}, close() {},
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name), toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); } } };
  }
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const body = element(), requests = [];
  const saved = { code: 'AAAAAA', name: creator, hostKey: 'host-secret' };
  const context = vm.createContext({
   document: { getElementById: get, createElement: element, body },
   localStorage: { getItem: key => key === 'lobbywatch-session' ? JSON.stringify(saved) : null, setItem() {} },
   location: { search: '?lobby=BBBBBB' }, history: { replaceState() {} }, URLSearchParams, URL, console,
   setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
   fetch: async (url, options) => {
    if (url === '/api/config') return { ok: true, json: async () => ({ realtime: false }) };
    const input = JSON.parse(options.body); requests.push({ url, input });
    const host = !!input.hostKey;
    return { ok: true, json: async () => ({ session: 'new-session', host, room: {
     name: 'Movie night', hostName: creator, romantic: !host, queue: [], members: [], messages: [], videoId: ''
    } }) };
   }
  });
  vm.runInContext(source, context);
  get('joinCode').value = 'AAAAAA'; get('displayName').value = joining;
  await get('lobbyForm').onsubmit({ preventDefault() {} });
  assert.equal(requests[0].input.hostKey, expectedKey);
  assert.equal(body.classList.contains('romantic'), !expectedKey);
  if (!expectedKey) assert.match(get('roomStatus').textContent, /DATE NIGHT/);
  assert.equal(get('formError').textContent, '');
 });
}
