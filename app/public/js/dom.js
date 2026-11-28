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
