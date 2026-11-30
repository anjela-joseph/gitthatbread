// Backdrop for home and Code Viva, in the brand colours (tokens --fx-* in base.css). Best available of:
//   1. React Bits AeroShards: glass shards streaming down the right margin, beside the example card (WebGPU,
//      screens 960 px and wider; on narrower screens the ribbons would run through the text)
//   2. Vanta FOG: a slow warm haze (WebGL): phones, tablets, and when WebGPU is missing or fails to start
//   3. nothing: the page's paper texture (base.css) on its own
// Skipped for reduced motion, Save-Data, slow connections and low-memory devices (the paper stays). It keeps
// running from home into the viva, and is torn down on every other screen to give back the GPU and battery.
import { island } from './islands.js';

const host = document.getElementById('fx');
const SLOW_NET = /(^|-)2g$|^3g$/;
const dark = matchMedia('(prefers-color-scheme: dark)');
let mode = null;      // 'shards' | 'fog' | null
let shards = null;    // { dispose, layer } for the AeroShards island
let fog = null;       // Vanta instance
let wanted = false;
let stopTimer = 0;

function canAnimate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  const net = navigator.connection;
  if (net && (net.saveData || SLOW_NET.test(net.effectiveType || ''))) return false;
  if (navigator.deviceMemory && navigator.deviceMemory < 4) return false;
  return true;
}

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--fx-${name}`).trim();
const wide = () => matchMedia('(min-width: 960px)').matches; // the two-column home layout (screens.css)

function startShards() {
  mode = 'shards';
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  host.append(layer);
  const fallBack = () => {
    if (mode !== 'shards') return;
    disposeShards();
    if (wanted) startFog();
  };
  shards = {
    layer,
    dispose: island(layer, () => import('./bits/AeroShards.js'), {
      shardColor: token('shard'), accentColor: token('accent'), lightMode: !dark.matches,
      placement: 'right', markers: 'none', // keeps the headline column clear; the + markers drift across the text
      dpr: 1.5, speed: 0.6, glow: 0.3, vignette: 0.2,
      mouseInteraction: matchMedia('(pointer: fine)').matches,
      pulseOnClick: false, holdToGather: false, // clicks and presses on home are for its buttons and fields
      onError: (e) => { console.warn('[fx] AeroShards unavailable, using the fog:', e.message); fallBack(); },
    }, { onFail: fallBack }),
  };
}

function disposeShards() {
  if (!shards) return;
  shards.dispose();
  shards.layer.remove();
  shards = null;
}

function startFog() {
  mode = 'fog';
  import('../vendor/vanta-fog.js').then(({ default: FOG }) => {
    if (!wanted || mode !== 'fog' || fog) return;
    const hex = (name) => parseInt(token(name).slice(1), 16);
    try {
      fog = FOG({
        el: host, baseColor: hex('base'), lowlightColor: hex('low'), midtoneColor: hex('mid'), highlightColor: hex('high'),
        mouseControls: false, touchControls: false, gyroControls: false,
        minHeight: 0, minWidth: 0,
        speed: 0.7, zoom: 0.75, blurFactor: 0.6,
        scale: 2, scaleMobile: 4, // render at half (phones: quarter) resolution: invisible on a blur, far cheaper
      });
    } catch (e) { console.warn('[fx] no WebGL either, keeping the plain paper:', e); }
  }).catch(() => {});
}

function teardown() {
  disposeShards();
  if (fog) { fog.destroy(); fog = null; }
  mode = null;
}

/** Show the backdrop (idempotent). */
export function start() {
  wanted = true;
  clearTimeout(stopTimer);
  if (!host) return;
  host.classList.add('on');
  if (mode || !canAnimate()) return;
  if ('gpu' in navigator && wide()) startShards(); else startFog();
}

/** Hide it. Deferred a tick so a screen that calls start() right after (home, viva) keeps the running effect. */
export function stop() {
  wanted = false;
  clearTimeout(stopTimer);
  stopTimer = setTimeout(() => {
    if (wanted || !host) return;
    teardown();
    host.classList.remove('on');
  }, 0);
}

// Theme switch: the colours (and AeroShards' light mode) are fixed at start, so restart on the new tokens.
dark.addEventListener('change', () => { if (mode && wanted) { teardown(); start(); } });
