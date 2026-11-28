// Fetch wrapper: JSON in/out, quiet exponential backoff on network error / 5xx (the screens say what is happening).
// Retries reuse the same URL and body, so the turnId in the path is stable across attempts.
import { sleep } from './dom.js';

const DELAYS = [1000, 2000, 4000, 8000, 16000]; // 6 tries total

export class ApiError extends Error {
  constructor(status, code, message, data) {
    super(message || 'Request failed');
    this.status = status; this.code = code; this.data = data;
  }
}

/**
 * request('POST', '/api/x', {json} | {body: Blob, headers, retry})
 * Throws ApiError for 4xx (no retry). Network errors and 5xx are retried with backoff;
 * with retry:false a 5xx is returned straight away. `maxServerRetries` caps how many 5xx answers are
 * retried (network errors keep the full backoff); a 5xx whose error code is in `noRetryCodes` is never
 * retried. When retries run out, a 5xx surfaces the server's own message; only a request that never got
 * a response says "Could not reach the server".
 */
export async function request(method, path, { json, body, headers = {}, signal, retry = true, maxServerRetries = DELAYS.length, noRetryCodes = [] } = {}) {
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

  let serverRetries = 0;
  for (let attempt = 0; attempt < DELAYS.length + 1; attempt++) {
    let res = null;
    try { res = await fetch(path, init); } catch (e) { if (e.name === 'AbortError') throw e; }
    const last = attempt === DELAYS.length;
    if (res && (res.status < 500 || !retry || last || serverRetries >= maxServerRetries)) return read(res);
    if (res && noRetryCodes.length) {
      const peek = await res.clone().json().catch(() => null);
      if (peek && peek.error && noRetryCodes.includes(peek.error.code)) return read(res);
    }
    if (res) serverRetries++;
    if (last) break;
    await sleep(DELAYS[attempt]);
  }
  throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.');
}

const baseMime = (t) => (t || 'audio/webm').split(';')[0];

export const api = {
  config: () => request('GET', '/api/config'),
  sample: () => request('GET', '/api/sample'),
  // No 5xx retries: each attempt can spend up to 25 GitHub requests, and the server's message says what went wrong.
  analyze: (url, folder) => request('POST', '/api/repos/analyze', { json: folder ? { url, folder } : { url }, retry: false }),
  // kind 'viva' + a WAV body lets the server use Wispr Flow; repoKey gives Wispr the project's terms.
  // A 5xx here means the server already tried every speech engine: retry once, then the step falls back to the
  // browser's live transcript instead of waiting through six full chains.
  transcribe: (turnId, blob, lang, { kind = 'pitch', repoKey = '' } = {}) => request('POST', `/api/turns/${encodeURIComponent(turnId)}/transcribe`,
    { body: blob, maxServerRetries: 1, headers: { 'Content-Type': baseMime(blob.type), 'X-Lang-Hint': lang || 'en-IN', 'X-Turn-Kind': kind, ...(repoKey ? { 'X-Repo-Key': repoKey } : {}) } }),
  // llm_invalid: the grader already retried once server-side; let the learner choose to try again.
  grade: (turnId, payload) => request('POST', `/api/turns/${encodeURIComponent(turnId)}/grade`, { json: { ...payload, confirmed: true }, noRetryCodes: ['llm_invalid'] }),
  pitchGrade: (turnId, payload) => request('POST', `/api/pitch/${encodeURIComponent(turnId)}/grade`, { json: { ...payload, confirmed: true }, noRetryCodes: ['llm_invalid'] }),
  createSession: (mode, repoKey) => request('POST', '/api/sessions', { json: { mode, repoKey } }),
  finish: (id) => request('POST', `/api/sessions/${encodeURIComponent(id)}/finish`, { json: {} }),
  sessions: () => request('GET', '/api/sessions'),
  progress: () => request('GET', '/api/progress'),
  session: (id) => request('GET', `/api/sessions/${encodeURIComponent(id)}`),
  deleteSession: (id) => request('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  deleteAll: () => request('DELETE', '/api/me/data'),
  authRequest: (email) => request('POST', '/api/auth/request', { json: { email } }),
  authMe: () => request('GET', '/api/auth/me'),
  logout: () => request('POST', '/api/auth/logout', { json: {} }),
};
