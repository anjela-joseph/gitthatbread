// Microphone recording + waveform + RMS voice-activity detection.
// Usage: const r = new Recorder({canvas, maxSec, onStop, ...}); await r.prepare(); r.begin();

/** Prefer opus/webm, fall back to mp4 (Safari), else browser default. */
export function pickMime() {
  if (!window.MediaRecorder) return '';
  const c = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return c.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

/** Classify getUserMedia failures into codes the UI understands. */
function micError(e) {
  const err = new Error(e.message || 'Microphone error');
  const n = e.name;
  if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') err.code = 'denied';
  else if (n === 'NotFoundError' || n === 'DevicesNotFoundError') err.code = 'nomic';
  else err.code = 'mic_error';
  return err;
}

export class Recorder {
  /**
   * opts: canvas, maxSec=90, vadStop=true (stop after silenceStopMs following speech),
   * silenceStopMs=3000, initialSilenceMs=8000 (0 disables), countdownFrom=15 (0 disables),
   * onSpeech(), onInitialSilence(n), onCountdown(secLeft), onTick(elapsedSec), onStop(result)
   */
  constructor(opts) {
    this.o = { maxSec: 90, vadStop: true, silenceStopMs: 3000, initialSilenceMs: 8000, countdownFrom: 15, threshold: 0.015, ...opts };
    this.stopped = false; this.speech = false;
  }

  async prepare() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('Microphone needs a secure (HTTPS) page.'); e.code = 'insecure'; throw e;
    }
    if (!window.MediaRecorder) { const e = new Error('This browser cannot record audio.'); e.code = 'unsupported'; throw e; }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) { throw micError(e); }
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.ctx.createMediaStreamSource(this.stream).connect(this.analyser); // not routed to speakers
    this.buf = new Float32Array(this.analyser.fftSize);
    this.drawIdle();
  }

  begin() {
    const mime = pickMime();
    this.mr = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.chunks = [];
    this.mr.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.mr.onstop = () => this.finish();
    this.mr.start(250);
    const now = performance.now();
    this.t0 = now; this.lastSpeechAt = now; this.speechMs = 0; this.lastMark = now;
    this.silentIntervals = 0; this.lastCountdown = null;
    this.timer = setInterval(() => this.tick(), 50);
  }

  async start() { await this.prepare(); this.begin(); }

  rms() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
    return Math.sqrt(s / this.buf.length);
  }

  tick() {
    if (this.stopped) return;
    const o = this.o; const now = performance.now();
    const level = this.rms();
    this.draw(level);
    // `paused` is set by the caller while the app itself is speaking (TTS echo must not count as speech)
    if (level > o.threshold && !this.paused) {
      this.speechMs += 50; this.lastSpeechAt = now;
      if (!this.speech && this.speechMs >= 200) { this.speech = true; o.onSpeech && o.onSpeech(); }
    }
    const elapsed = (now - this.t0) / 1000;
    o.onTick && o.onTick(elapsed);

    // Initial silence: every 8 s with no speech at all -> callback n = 1, 2, ...
    if (!this.speech && o.initialSilenceMs && now - this.lastMark >= o.initialSilenceMs) {
      this.lastMark = now; this.silentIntervals++;
      o.onInitialSilence && o.onInitialSilence(this.silentIntervals);
      if (this.stopped) return;
    }
    // Post-speech silence stop
    if (o.vadStop && this.speech && now - this.lastSpeechAt >= o.silenceStopMs) return this.stop('silence');
    // Countdown in the final seconds
    const left = Math.ceil(o.maxSec - elapsed);
    if (o.countdownFrom && left <= o.countdownFrom && left !== this.lastCountdown) {
      this.lastCountdown = left; o.onCountdown && o.onCountdown(Math.max(0, left));
    }
    if (elapsed >= o.maxSec) this.stop('cap');
  }

  stop(reason = 'tap') {
    if (this.stopped) return;
    this.stopped = true; this.reason = reason;
    clearInterval(this.timer);
    if (this.mr && this.mr.state !== 'inactive') this.mr.stop(); else this.finish();
  }

  finish() {
    const durationSec = this.t0 ? (performance.now() - this.t0) / 1000 : 0;
    const type = (this.mr && this.mr.mimeType) || pickMime() || 'audio/webm';
    const blob = new Blob(this.chunks || [], { type });
    this.release();
    this.o.onStop && this.o.onStop({ blob, reason: this.reason, speech: this.speech, durationSec: Math.min(durationSec, this.o.maxSec) });
  }

  /** Abort without producing a result (navigating away). */
  cancel() {
    this.stopped = true; clearInterval(this.timer);
    try { if (this.mr && this.mr.state !== 'inactive') { this.mr.onstop = null; this.mr.stop(); } } catch { /* ignore */ }
    this.release();
  }

  release() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
    this.stream = null;
  }

  // ---- waveform: a row of bars scaled by the current RMS level, rolling left ----
  drawIdle() { this.bars = []; this.draw(0); }
  draw(level) {
    const c = this.o.canvas; if (!c) return;
    const g = c.getContext('2d');
    const w = c.width = c.clientWidth * (window.devicePixelRatio || 1);
    const hgt = c.height = c.clientHeight * (window.devicePixelRatio || 1);
    this.bars.push(Math.min(1, level * 8));
    const n = Math.floor(w / 6); if (this.bars.length > n) this.bars.splice(0, this.bars.length - n);
    g.clearRect(0, 0, w, hgt);
    g.fillStyle = getComputedStyle(c).color || '#f5c542';
    this.bars.forEach((v, i) => {
      const bh = Math.max(2, v * hgt);
      g.fillRect(w - (this.bars.length - i) * 6, (hgt - bh) / 2, 4, bh);
    });
  }
}
