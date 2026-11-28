// Live (browser) speech recognition for an interim transcript. Entirely optional:
// if SpeechRecognition is missing or errors, everything else still works.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const sttSupported = !!SR;

export const LANGS = [
  ['en-IN', 'English / Hinglish'], ['hi-IN', 'Hindi'], ['ta-IN', 'Tamil'], ['ml-IN', 'Malayalam'],
];

export class LiveSTT {
  /** onUpdate(finalText, interimText) */
  constructor(onUpdate) { this.onUpdate = onUpdate; this.active = false; this.finalText = ''; this.interim = ''; }

  start(lang = 'en-IN') {
    if (!SR) return false;
    this.active = true; this.finalText = ''; this.interim = ''; this.lang = lang;
    this.spawn();
    return true;
  }

  spawn() {
    if (!this.active) return;
    const r = new SR();
    r.continuous = true; r.interimResults = true; r.lang = this.lang;
    r.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) this.finalText += (this.finalText ? ' ' : '') + res[0].transcript.trim();
        else interim += res[0].transcript;
      }
      this.interim = interim;
      this.onUpdate && this.onUpdate(this.finalText, interim);
    };
    // Chrome ends recognition after pauses; restart while we are still recording.
    r.onend = () => { if (this.active) setTimeout(() => this.spawn(), 100); };
    r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') this.active = false; };
    this.rec = r;
    try { r.start(); } catch { /* already started */ }
  }

  /** Stop and return the best transcript text. */
  stop() {
    this.active = false;
    try { this.rec && this.rec.stop(); } catch { /* ignore */ }
    return (this.finalText + (this.interim ? ' ' + this.interim : '')).trim();
  }
}
