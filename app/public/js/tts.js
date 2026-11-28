// Text-to-speech via speechSynthesis, plus a soft WebAudio beep.
const synth = window.speechSynthesis;
export const ttsSupported = !!synth;
let voice = null;

function pickVoice() {
  if (!synth) return null;
  const vs = synth.getVoices();
  return vs.find((v) => v.lang === 'en-IN') || vs.find((v) => v.lang.replace('_', '-') === 'en-IN')
    || vs.find((v) => /^en/i.test(v.lang)) || null;
}
if (synth) synth.addEventListener?.('voiceschanged', () => { voice = pickVoice(); });

let current = null; // {resolve}

/** Speak text; resolves when finished OR cancelled (never rejects). rate 1.0 normal, 0.8 slower. */
export function speak(text, { rate = 1.0 } = {}) {
  return new Promise((resolve) => {
    if (!synth || !text) return resolve();
    cancel();
    const u = new SpeechSynthesisUtterance(text);
    voice = voice || pickVoice();
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-IN';
    u.rate = rate;
    const done = () => { if (current && current.u === u) current = null; resolve(); };
    u.onend = done; u.onerror = done;
    current = { u, resolve };
    synth.speak(u);
  });
}

/** Interrupt speech; the pending speak() promise resolves. */
export function cancel() {
  if (!synth) return;
  const c = current; current = null;
  synth.cancel();
  if (c) c.resolve();
}

export const isSpeaking = () => !!synth && (synth.speaking || !!current);

let actx = null;
/** Short, quiet sine beep (default 880 Hz, 0.15 s). */
export function beep(freq = 880, ms = 150) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    actx = actx || new AC();
    if (actx.state === 'suspended') actx.resume();
    const o = actx.createOscillator(); const g = actx.createGain();
    o.frequency.value = freq; o.type = 'sine';
    const t = actx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.connect(g).connect(actx.destination);
    o.start(t); o.stop(t + ms / 1000 + 0.02);
  } catch { /* audio blocked: silent */ }
}
