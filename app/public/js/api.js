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
 * request('POST', '/api/x', {json} | {body: Blob, headers})
 * Throws ApiError for 4xx (no retry) and for exhausted retries (code 'network').
 */
export async function request(method, path, { json, body, headers = {}, signal } = {}) {
  const init = { method, headers: { ...headers }, credentials: 'same-origin', signal };
  if (json !== undefined) { init.body = JSON.stringify(json); init.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) init.body = body;

  let reconnecting = false;
  try {
    for (let attempt = 0; attempt < DELAYS.length + 1; attempt++) {
      let res = null;
      try { res = await fetch(path, init); } catch (e) { if (e.name === 'AbortError') throw e; }
      if (res && res.status < 500) {
        if (reconnecting) { inFlightRetries--; reconnecting = false; if (!inFlightRetries) banner(false); }
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
        if (!res.ok) {
          const err = data && data.error;
          throw new ApiError(res.status, err?.code || 'http_' + res.status, err?.message || res.statusText, data);
        }
        return data;
      }
      if (attempt === DELAYS.length) break;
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
  analyze: (url, folder) => request('POST', '/api/repos/analyze', { json: folder ? { url, folder } : { url } }),
  transcribe: (turnId, blob, lang) => request('POST', `/api/turns/${encodeURIComponent(turnId)}/transcribe`,
    { body: blob, headers: { 'Content-Type': baseMime(blob.type), 'X-Lang-Hint': lang || 'en-IN' } }),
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
