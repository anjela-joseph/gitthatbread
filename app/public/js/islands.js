// React islands: screens are built with plain DOM (dom.js), and a few spots are enhanced with React Bits
// components from js/bits/. React and each component load on first use, so screens never wait for them,
// and if loading fails (offline, old browser) the plain DOM simply stays as it was.

/** True when the device asks for less motion: skip decorative islands entirely, React included. */
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

let kit = null;
const loadKit = () => kit || (kit = import('../vendor/react.js').then((R) => {
  const { html, useLayoutEffect, useRef } = R;
  // Calls onReady after React's first commit, before paint, so the swap from plain DOM never flashes.
  const Ready = ({ onReady, children }) => { useLayoutEffect(() => { if (onReady) onReady(); }, []); return children; };
  // Moves existing DOM nodes (with their listeners) inside a React-rendered wrapper.
  const Slot = ({ nodes }) => {
    const ref = useRef(null);
    useLayoutEffect(() => { ref.current.append(...nodes); }, []);
    return html`<div className="bits-slot" ref=${ref}></div>`;
  };
  return { R, Ready, Slot };
}).catch((e) => { kit = null; throw e; }));

/**
 * Render a React Bits component into `el`.
 *   load:    () => import('./bits/Name.js')
 *   props:   the component's props
 *   wrap:    true moves el's current children inside the component (for wrappers such as SpotlightCard)
 *   onReady: runs once the component is on screen
 *   timeout: ms to wait for the code; after that the plain version stays for this screen (an entrance
 *            animation that arrives late would replay text the student has already read)
 *   onFail:  runs instead of onReady when loading fails or times out
 * Returns dispose(): unmounts it, or cancels a mount that is still loading.
 */
export function island(el, load, props = {}, { wrap = false, onReady, onFail, timeout = 0 } = {}) {
  let root = null;
  let dead = false;
  const giveUp = (err) => {
    if (dead) return;
    dead = true;
    if (err) console.warn('[islands] kept the plain version:', err);
    if (onFail) onFail();
  };
  const timer = timeout ? setTimeout(giveUp, timeout) : 0;
  Promise.all([loadKit(), load()]).then(([{ R, Ready, Slot }, mod]) => {
    clearTimeout(timer);
    if (dead || !el.isConnected) return;
    const C = mod.default;
    const nodes = wrap ? [...el.childNodes] : null;
    root = R.createRoot(el);
    root.render(R.html`<${Ready} onReady=${onReady}>${wrap
      ? R.html`<${C} ...${props}><${Slot} nodes=${nodes} /><//>`
      : R.html`<${C} ...${props} />`}<//>`);
  }).catch((e) => { clearTimeout(timer); giveUp(e); });
  return () => { clearTimeout(timer); dead = true; if (root) { root.unmount(); root = null; } };
}

/**
 * For entrance animations: hide el's plain content until the island is up, and show it as-is if the island
 * fails or is slow. Returns the island options to pass along. CSS .bits-pending also unhides after 1.5 s.
 */
export function pending(el, timeout = 1000) {
  el.classList.add('bits-pending');
  const show = () => el.classList.remove('bits-pending');
  return { onReady: show, onFail: show, timeout };
}

const noop = () => {};

/**
 * React Bits SplitText on a heading: sets its text, then the words rise in. The heading keeps the plain
 * text as its accessible name. With reduced motion it only sets the text. Returns dispose().
 */
export function splitHeading(el, text) {
  el.textContent = text;
  if (reduceMotion()) return noop;
  el.setAttribute('aria-label', text);
  return island(el, () => import('./bits/SplitText.js'),
    { text, tag: 'span', splitType: 'words', effect: 'rise', mask: true, delay: 55, duration: 0.9, textAlign: 'inherit', trigger: 'load' },
    pending(el));
}

/**
 * React Bits RubberSegment in place of a plain .seg button group: the highlight slides and stretches to the
 * chosen option. `el` wraps the plain group (class seg-wrap) and is replaced by it; arrow keys, Home/End and
 * screen readers get a radio group. It keeps its own selection; onChange(value) reports each pick.
 * items: [{ value, label }]. Returns dispose().
 */
export function segment(el, { items, value, label, onChange, onReady }) {
  if (reduceMotion()) return noop;
  return island(el, () => import('./bits/RubberSegment.js'), {
    items, defaultValue: value, onChange, 'aria-label': label,
    size: 'lg', radius: 12, inset: 4,
    trackColor: 'var(--sunken)', thumbColor: 'var(--surface)', textColor: 'var(--text-2)', activeTextColor: 'var(--text)',
  }, { onReady });
}

/**
 * React Bits SpotlightCard around an existing card: a soft amber light follows the pointer (or keyboard
 * focus) across it. The card's children move inside; `cardClass` gives the inner card the card's look,
 * and the outer element gets .lit (CSS turns it into a plain frame). Returns dispose().
 */
export function spotlight(el, cardClass) {
  if (reduceMotion()) return noop;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  return island(el, () => import('./bits/SpotlightCard.js'), {
    className: cardClass, theme: dark ? 'dark' : 'light', spotlightColor: 'var(--brand)',
    intensity: dark ? 0.16 : 0.5, borderGlow: 0.7, spotlightSize: 320, proximity: 120,
    style: { '--spotlight-card-surface': 'var(--surface)', '--spotlight-card-border': 'var(--line)', '--spotlight-card-shadow': 'var(--shadow)' },
  }, { wrap: true, onReady: () => el.classList.add('lit') });
}
