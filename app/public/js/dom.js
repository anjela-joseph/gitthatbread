// Tiny DOM helpers. Never uses innerHTML, so transcripts / repo text can't inject markup.

/** h('div', {class:'x', onclick:fn}, 'text', childEl, [more]) */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  add(el, kids);
  return el;
}

function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
}

// Stroke icons drawn on a 24px grid. Built with createElementNS, never innerHTML.
const SVGNS = 'http://www.w3.org/2000/svg';
const ICONS = {
  mic: [['rect', { x: 9, y: 2.5, width: 6, height: 12, rx: 3 }], ['path', { d: 'M5 11a7 7 0 0 0 14 0' }], ['path', { d: 'M12 18v3.5' }]],
  stop: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5, fill: 'currentColor', stroke: 'none' }]],
  play: [['path', { d: 'M8 5.2v13.6L18.5 12z', fill: 'currentColor', stroke: 'none' }]],
  speaker: [['path', { d: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M15.5 9a4.5 4.5 0 0 1 0 6' }], ['path', { d: 'M18 6.5a8 8 0 0 1 0 11' }]],
  repeat: [['path', { d: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3' }], ['path', { d: 'M4.5 4.5v3.8h3.8' }]],
  slower: [['path', { d: 'M4.5 16.5a7.5 7.5 0 1 1 15 0' }], ['path', { d: 'M12 16.5 8.6 12.4' }]],
  skip: [['path', { d: 'M6 5.5 15 12l-9 6.5z', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M18 5.5v13' }]],
  help: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M9.6 9.4a2.5 2.5 0 0 1 4.8 1c0 1.8-2.4 2.1-2.4 3.6' }], ['path', { d: 'M12 17.3h.01' }]],
  camera: [['rect', { x: 2.5, y: 6.5, width: 13, height: 11, rx: 2.5 }], ['path', { d: 'M15.5 10.5 21 7.5v9l-5.5-3z' }]],
  camoff: [['rect', { x: 2.5, y: 6.5, width: 13, height: 11, rx: 2.5 }], ['path', { d: 'M15.5 10.5 21 7.5v9l-5.5-3z' }], ['path', { d: 'M3 3l18 18' }]],
  captions: [['rect', { x: 2.5, y: 5.5, width: 19, height: 13, rx: 2.5 }], ['path', { d: 'M10.5 10.2a2.2 2.2 0 1 0 0 3.6' }], ['path', { d: 'M17 10.2a2.2 2.2 0 1 0 0 3.6' }]],
  hangup: [['path', { d: 'M3.2 13.6c4.9-4.4 12.7-4.4 17.6 0l-1.9 2.7c-.3.4-.9.6-1.4.3l-2.7-1.3c-.4-.2-.7-.7-.6-1.1l.1-1.6a12.6 12.6 0 0 0-4.6 0l.1 1.6c.1.4-.2.9-.6 1.1l-2.7 1.3c-.5.3-1.1.1-1.4-.3z', fill: 'currentColor', stroke: 'none' }]],
  github: [['path', { d: 'M9 19c-4 1.3-4-2-6-2.5m12 4.5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21' }]],
};

/** icon('mic', 'icon i-mic') -> decorative <svg> (aria-hidden). */
export function icon(name, cls = 'icon') {
  const s = document.createElementNS(SVGNS, 'svg');
  const attrs = { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, String(v));
  for (const [tag, a] of ICONS[name] || []) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
    s.append(e);
  }
  return s;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(root, ...nodes) { clear(root); add(root, nodes); return root; }

/** Announce to the aria-live region (also fine to call repeatedly with same text). */
export function say(msg) {
  const s = document.getElementById('status');
  if (!s) return;
  s.textContent = '';
  setTimeout(() => { s.textContent = msg; }, 30);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 't-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

export function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

export function errorText(e) {
  return (e && (e.message || (e.error && e.error.message))) || 'Something went wrong.';
}
