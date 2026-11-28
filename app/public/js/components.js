// Small interactive pieces adapted from React Bits (reactbits.dev): Stepper, BlurText, CountUp.
// Rebuilt without React so the app keeps working offline with no build step. All respect reduced motion.
import { h, clear } from './dom.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Stepper: numbered steps with the current one highlighted, plus one line saying what to do now.
 * createStepper(['Listen', 'Answer', ...]) -> { el, set(index, hint) }
 */
export function createStepper(labels, { label = 'Progress' } = {}) {
  const items = labels.map((text, i) => h('li', { class: 'step' },
    h('span', { class: 'step-dot', 'aria-hidden': 'true' }, String(i + 1)),
    h('span', { class: 'step-label' }, text)));
  const list = h('ol', { class: 'stepper-list', 'aria-label': label }, items);
  const hint = h('p', { class: 'stepper-hint' });
  const el = h('div', { class: 'stepper' }, list, hint);
  let current = -1;
  function set(index, text) {
    if (index !== current) {
      current = index;
      items.forEach((li, i) => {
        li.classList.toggle('done', i < index);
        li.classList.toggle('now', i === index);
        if (i === index) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
    }
    if (typeof text === 'string') hint.textContent = text;
  }
  return { el, set };
}

/**
 * BlurText: words fade in from a soft blur, one after another. Screen readers get the plain sentence.
 * reveal(element, 'Why did you choose FastAPI?')
 */
export function reveal(el, text, { stagger = 45 } = {}) {
  clear(el);
  if (reducedMotion()) { el.textContent = text; return; }
  el.append(h('span', { class: 'sr-only' }, text));
  const words = h('span', { class: 'blur-text', 'aria-hidden': 'true' });
  text.split(/(\s+)/).forEach((part, i) => {
    if (!part.trim()) { words.append(part); return; }
    words.append(h('span', { class: 'blur-word', style: `animation-delay:${Math.round((i / 2) * stagger)}ms` }, part));
  });
  el.append(words);
}

/** CountUp: animates a number from 0 to `to`. Returns the element. countUp(h('span'), 72) */
export function countUp(el, to, { duration = 900, decimals = 0 } = {}) {
  const fmt = (v) => v.toFixed(decimals);
  const target = Number(to);
  if (!Number.isFinite(target)) { el.textContent = String(to); return el; }
  if (reducedMotion()) { el.textContent = fmt(target); return el; }
  el.textContent = fmt(0);
  const t0 = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    el.textContent = fmt(target * (1 - Math.pow(1 - p, 3))); // ease-out cubic
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return el;
}
