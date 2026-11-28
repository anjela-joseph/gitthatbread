// Recording -> 16 kHz mono 16-bit PCM WAV, the format Wispr Flow accepts (used for Code Viva answers).
// MediaRecorder gives webm/opus (or mp4); the browser decodes it and resamples it offline. No libraries.

const RATE = 16000;

export async function toWav16k(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AC || !OAC) throw new Error('This browser cannot convert audio.');
  const ctx = new AC();
  let decoded;
  try { decoded = await ctx.decodeAudioData(await blob.arrayBuffer()); }
  finally { ctx.close().catch(() => {}); }
  const frames = Math.max(1, Math.ceil(decoded.duration * RATE));
  const off = new OAC(1, frames, RATE); // one channel: stereo input is mixed down
  const src = off.createBufferSource();
  src.buffer = decoded; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  return new Blob([encodeWav(pcm, RATE)], { type: 'audio/wav' });
}

/** Float samples [-1, 1] -> WAV bytes (PCM16, mono). */
export function encodeWav(samples, rate = RATE) {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return v.buffer;
}
