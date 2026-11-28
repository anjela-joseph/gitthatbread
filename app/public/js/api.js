// Fetch wrapper: JSON in/out, exponential backoff on network error / 5xx, global "Reconnecting…" banner.
// Retries reuse the same URL and body, so the turnId in the path is stable across attempts.
import { sleep } from './dom.js';

const DELAYS = [1000, 2000, 4000, 8000, 16000]; // 6 tries total
let inFlightRetries = 0;

function banner(on) {
  const el = document.getElementById('banner');
  if (el) el.hidden = !on;
}

export class ApiError extends Error {
  constructor(status, code, message, data) {
    super(message || 'Request failed');
    this.status = status; this.code = code; this.data = data;
  }
}

/**
 * request('POST', '/api/x', {json} | {body: Blob, headers, retry})
 * Throws ApiError for 4xx (no retry). Network errors and 5xx are retried with backoff;
 * with retry:false a 5xx is returned straight away. When retries run out, a 5xx surfaces the
 * server's own message; only a request that never got a response says "Could not reach the server".
 */
export async function request(method, path, { json, body, headers = {}, signal, retry = true } = {}) {
  const init = { method, headers: { ...headers }, credentials: 'same-origin', signal };
  if (json !== undefined) { init.body = JSON.stringify(json); init.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) init.body = body;

  const read = async (res) => {
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    if (!res.ok) {
      const err = data && data.error;
      throw new ApiError(res.status, err?.code || 'http_' + res.status, err?.message || res.statusText, data);
    }
    return data;
  };

  let reconnecting = false;
  try {
    for (let attempt = 0; attempt < DELAYS.length + 1; attempt++) {
      let res = null;
      try { res = await fetch(path, init); } catch (e) { if (e.name === 'AbortError') throw e; }
      const last = attempt === DELAYS.length;
      if (res && (res.status < 500 || !retry || last)) {
        if (reconnecting) { inFlightRetries--; reconnecting = false; if (!inFlightRetries) banner(false); }
        return await read(res);
      }
      if (last) break;
      if (!reconnecting) { reconnecting = true; inFlightRetries++; banner(true); }
      await sleep(DELAYS[attempt]);
    }
    throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.');
  } finally {
    if (reconnecting) { inFlightRetries--; if (!inFlightRetries) banner(false); }
  }
}

const baseMime = (t) => (t || 'audio/webm').split(';')[0];

export const api = {
  config: () => request('GET', '/api/config'),
  sample: () => request('GET', '/api/sample'),
  // No 5xx retries: each attempt can spend up to 25 GitHub requests, and the server's message says what went wrong.
  analyze: (url, folder) => request('POST', '/api/repos/analyze', { json: folder ? { url, folder } : { url }, retry: false }),
  // kind 'viva' + a WAV body lets the server use Wispr Flow; repoKey gives Wispr the project's terms.
  transcribe: (turnId, blob, lang, { kind = 'pitch', repoKey = '' } = {}) => request('POST', `/api/turns/${encodeURIComponent(turnId)}/transcribe`,
    { body: blob, headers: { 'Content-Type': baseMime(blob.type), 'X-Lang-Hint': lang || 'en-IN', 'X-Turn-Kind': kind, ...(repoKey ? { 'X-Repo-Key': repoKey } : {}) } }),
  grade: (turnId, payload) => request('POST', `/api/turns/${encodeURIComponent(turnId)}/grade`, { json: { ...payload, confirmed: true } }),
  pitchGrade: (turnId, payload) => request('POST', `/api/pitch/${encodeURIComponent(turnId)}/grade`, { json: { ...payload, confirmed: true } }),
  createSession: (mode, repoKey) => request('POST', '/api/sessions', { json: { mode, repoKey } }),
  finish: (id) => request('POST', `/api/sessions/${encodeURIComponent(id)}/finish`, { json: {} }),
  sessions: () => request('GET', '/api/sessions'),
  session: (id) => request('GET', `/api/sessions/${encodeURIComponent(id)}`),
  deleteSession: (id) => request('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  deleteAll: () => request('DELETE', '/api/me/data'),
  authRequest: (email) => request('POST', '/api/auth/request', { json: { email } }),
  authMe: () => request('GET', '/api/auth/me'),
  logout: () => request('POST', '/api/auth/logout', { json: {} }),
};
