const normalized = name => name.trim().toLowerCase();
export function romanticPair(hostName, guestName) {
 const host = normalized(hostName), guest = normalized(guestName);
 return (host === 'husband' && guest === 'wife') || (host === 'wife' && guest === 'husband');
}
export function queueAction(room, member, input, token, fail) {
 room.queue ||= [];
 if (input.action === 'add') {
  if (!member.host && !room.allowGuestQueue) fail(403, 'The host has not enabled guest submissions.');
  if (typeof input.videoId !== 'string' || !/^[\w-]{11}$/.test(input.videoId)) fail(400, 'Enter a valid YouTube video link.');
  if (room.queue.length >= 100) fail(400, 'The queue is full.');
  room.queue.push({ id: token(), videoId: input.videoId, name: member.name });
 } else {
  if (!member.host) fail(403, 'Only the host can manage the queue.');
  const index = room.queue.findIndex(item => item.id === input.id);
  if (!['play', 'remove'].includes(input.action) || index < 0) fail(400, 'Queue item not found.');
  const [item] = room.queue.splice(index, 1);
  if (input.action === 'play') Object.assign(room, { videoId: item.videoId, playing: true, position: 0, updatedAt: Date.now(), revision: room.revision + 1 });
 }
}
