'use strict';
// GitHub access. Only api.github.com with a fixed set of endpoints; owner/repo are validated by strict regex.

const OWNER_RE = /^[A-Za-z0-9-]{1,39}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const API = 'https://api.github.com';
const MAX_REQUESTS = 25;
const TIMEOUT_MS = 8000;

class GhError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

function validPair(owner, repo) {
  if (!OWNER_RE.test(owner) || owner.startsWith('-') || owner.endsWith('-')) return null;
  if (repo.endsWith('.git')) repo = repo.slice(0, -4);
  if (!REPO_RE.test(repo) || /^\.+$/.test(repo)) return null;
  return { owner, repo };
}

// Accepts https://github.com/o/r[.git][/anything], github.com/o/r, and o/r. Returns {owner, repo} or null.
function parseRepoUrl(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s || s.length > 300 || /[\s\\\0]/.test(s)) return null;
  if (/(^|\/)\.\.?(\/|$)/.test(s.replace(/^[a-z]+:\/\/[^/]*/i, ''))) return null; // no dot segments
  if (/^(www\.)?github\.com\//i.test(s)) s ='https://' + s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || (u.port && u.port !== '443' && u.port !== '80')) return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    if (/%/.test(u.pathname)) return null;
    const seg = u.pathname.split('/').filter(Boolean);
    if (seg.length < 2) return null;
    return validPair(seg[0], seg[1]);
  }
  const m = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/.exec(s);
  return m ? validPair(m[1], m[2]) : null;
}

function createGithub({ token = '', fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, maxRequests = MAX_REQUESTS } = {}) {
  // One client per analysis so the request budget is per analysis.
  return function newSession() {
    let used = 0;
    async function api(path) {
      if (used >= maxRequests) throw new GhError('too_large', 'This repository needs more GitHub requests than we allow for one analysis.');
      used++;
      const headers = { accept: 'application/vnd.github+json', 'user-agent': 'gitthatbread', 'x-github-api-version': '2022-11-28' };
      if (token) headers.authorization = `Bearer ${token}`;
      let res;
      try {
        res = await fetchImpl(API + path, { headers, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
          throw new GhError('timeout', 'GitHub took too long to respond. Please try again in a moment.');
        }
        throw new GhError('github_error', 'We could not reach GitHub. Please check the connection and try again.');
      }
      if (res.ok) return res.json();
      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      const retryAfter = res.headers.get('retry-after');
      if (res.status === 429 || (res.status === 403 && (remaining === '0' || retryAfter))) {
        const resetAt = reset ? new Date(Number(reset) * 1000).toISOString() : retryAfter ? new Date(Date.now() + Number(retryAfter) * 1000).toISOString() : null;
        throw new GhError('rate_limited', 'GitHub is limiting requests right now. Please try again after the reset time.', { resetAt });
      }
      if (res.status === 404 || res.status === 403 || res.status === 401) {
        throw new GhError('not_found_or_private', 'We could not find that repository, or it is private. Only public repositories can be analyzed.');
      }
      if (res.status === 409) throw new GhError('empty_repo', 'That repository is empty: it has no commits yet.');
      throw new GhError('github_error', `GitHub returned an unexpected error (HTTP ${res.status}). Please try again later.`);
    }

    const enc = encodeURIComponent;
    return {
      get requestsUsed() { return used; },
      repo: (o, r) => api(`/repos/${enc(o)}/${enc(r)}`),
      commit: (o, r, branch) => api(`/repos/${enc(o)}/${enc(r)}/commits/${enc(branch)}`),
      tree: (o, r, sha) => {
        if (!SHA_RE.test(sha)) throw new GhError('github_error', 'GitHub returned an unexpected commit id.');
        return api(`/repos/${enc(o)}/${enc(r)}/git/trees/${sha}?recursive=1`);
      },
      blob: (o, r, sha) => {
        if (!SHA_RE.test(sha)) throw new GhError('github_error', 'GitHub returned an unexpected file id.');
        return api(`/repos/${enc(o)}/${enc(r)}/git/blobs/${sha}`);
      },
      readme: async (o, r, sha) => {
        try { return await api(`/repos/${enc(o)}/${enc(r)}/readme?ref=${sha}`); } catch (e) {
          if (e instanceof GhError && e.code === 'not_found_or_private') return null;
          throw e;
        }
      },
    };
  };
}

module.exports = { parseRepoUrl, createGithub, GhError, SHA_RE };
