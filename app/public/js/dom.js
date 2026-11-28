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
