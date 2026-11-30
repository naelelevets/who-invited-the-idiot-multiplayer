import {config} from './config.js';

const el = id => document.getElementById(id);
const storageKey = 'witi-phase1-v01';
const status = message => { el('status').textContent = message; };
let session;
try { session = JSON.parse(localStorage.getItem(storageKey)); } catch {}
session ??= {};
let view, localDeadline, busy = false;
const configured = Boolean(config.url && config.key);

function persist() {
  localStorage.setItem(storageKey, JSON.stringify(session));
}
function updateControls() {
  for (const button of document.querySelectorAll('button')) {
    button.disabled = busy || (!configured && !['leave','copy'].includes(button.id));
  }
  if (view) {
    el('start').disabled ||= localDeadline > performance.now();
  }
}
function display(data, midpoint) {
  view = data;
  localDeadline = data.deadlineMs === null ? null : midpoint + data.deadlineMs - data.serverMs;
  el('entry').hidden = true;
  el('room').hidden = false;
  el('roomCode').textContent = data.code;
  el('presses').textContent = data.presses;
  el('start').hidden = !data.isCreator;
  el('players').replaceChildren(...data.players.map(player => {
    const item = document.createElement('li');
    item.textContent = player.name + (player.you ? ' (you)' : '') +
      (player.connected ? ' · Connected' : ' · Disconnected');
    return item;
  }));
}
async function request(action, fields = {}) {
  const start = performance.now();
  const response = await fetch(config.url.replace(/\/$/, '') + '/rest/v1/rpc/witi_room', {
    method: 'POST',
    headers: {apikey: config.key, 'Content-Type': 'application/json'},
    body: JSON.stringify({action, token: session.token, room_code: session.code ?? null, ...fields}),
    signal: AbortSignal.timeout(6500)
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.message ?? 'Backend request failed');
    error.rejected = response.status === 400 && result.code === 'P0001';
    throw error;
  }
  return [result, (start + performance.now()) / 2];
}
async function transact(action, value) {
  if (busy || !configured) return;
  busy = true;
  updateControls();
  try {
    if (action === 'create' || action === 'join') {
      const name = el('name').value.trim();
      if (!name) throw new Error('Enter your name first.');
      if (action === 'join' && !/^[0-9A-Fa-f]{6}$/.test(value)) throw new Error('Enter the six-character room code.');
      session.token ??= crypto.randomUUID();
      session.name = name;
      persist();
      const [data, midpoint] = await request(action, {player_name: name, room_code: value ?? null});
      session.code = data.code;
      persist();
      display(data, midpoint);
    } else {
      if (!session.code) return;
      if (action !== 'sync' && !session.pending) {
        if (!view) throw new Error('Waiting for the room to reconnect.');
        session.pending = {action, seq: view.lastSeq + 1};
        persist();
      }
      const pending = session.pending;
      const [data, midpoint] = pending
        ? await request(pending.action, {seq: pending.seq})
        : await request('sync');
      if (pending) {
        delete session.pending;
        persist();
      }
      display(data, midpoint);
    }
    status('Connected');
  } catch (error) {
    if (error.rejected && session.pending) {
      delete session.pending;
      persist();
    }
    if (error.rejected && /Room missing or expired/.test(error.message) && session.code) {
      session = {name: session.name};
      persist();
      view = null;
      el('entry').hidden = false;
      el('room').hidden = true;
    }
    status((error.rejected || !session.code) ? error.message : 'Connection interrupted. Retrying…');
  } finally {
    busy = false;
    updateControls();
  }
}
el('name').value = session.name ?? '';
el('create').onclick = () => transact('create');
el('join').onsubmit = event => {
  event.preventDefault();
  transact('join', el('code').value.trim());
};
el('start').onclick = () => transact('start');
el('press').onclick = () => transact('press');
el('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(view.code); status('Room code copied'); }
  catch { status('Room code ' + view.code); }
};
el('leave').onclick = () => {
  session = {name: session.name};
  persist();
  location.reload();
};
setInterval(() => {
  if (session.code && !document.hidden) transact('sync');
}, 2000);
setInterval(() => {
  if (!view) return;
  const seconds = localDeadline === null ? '—' : Math.max(0, Math.ceil((localDeadline - performance.now()) / 1000));
  if (el('timer').textContent !== String(seconds)) el('timer').textContent = seconds;
  if (!busy) el('start').disabled = localDeadline > performance.now();
}, 125);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && session.code) transact('sync');
});
window.addEventListener('online', () => { if (session.code) transact('sync'); });
updateControls();
if (!configured) status('Setup required. Add the project URL and publishable key in config.js.');
else if (session.code) transact('sync');
