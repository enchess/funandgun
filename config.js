// Where is the multiplayer server?
//  - Served by the Node server (npm start, or a host like Render): leave this empty, it connects to the same address.
//  - Game on GitHub Pages + server somewhere else: put the server's address here, e.g. 'wss://my-runner.onrender.com/ws'
//  - You can also test with  ?server=wss://host/ws  in the page URL.
//  - If no server is reachable, the game runs in solo mode (you + the bot).
export const SERVER_URL = '';

// Phones/tablets: on-screen stick + jump button. Force with ?touch=1 (or ?touch=0 to disable).
const touchParam = new URLSearchParams(location.search).get('touch');
export const isTouch = touchParam === '1' || (touchParam !== '0' && matchMedia('(pointer: coarse)').matches);

export function resolveServerUrl() {
  const q = new URLSearchParams(location.search).get('server');
  if (q && /^wss?:\/\//.test(q)) return q;
  if (SERVER_URL) return SERVER_URL;
  if (location.protocol === 'file:' || location.hostname.endsWith('github.io')) return '';
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
