'use strict';
const crypto = require('crypto');
const express = require('express');

const COOKIE = 'gtb_owner';
const TOKEN_TTL_MS = 15 * 60 * 1000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function createAuth({ db, config, secret, mailer }) {
  const sign = (id) => crypto.createHmac('sha256', secret).update(id).digest('base64url');

  function setOwnerCookie(req, res, ownerId) {
    const secure = req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${COOKIE}=${ownerId}.${sign(ownerId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
  }

  function ensureOwnerRow(id) {
    db.prepare('INSERT OR IGNORE INTO owners (id, created_at) VALUES (?, ?)').run(id, Date.now());
  }

  // Middleware: sets req.ownerId (guest random id, or "user:<id>" after login).
  function owner(req, res, next) {
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    let id = null;
    if (raw) {
      const dot = raw.lastIndexOf('.');
      if (dot > 0) {
        const cand = raw.slice(0, dot);
        const sig = raw.slice(dot + 1);
        const exp = sign(cand);
        if (sig.length === exp.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp)) && /^(g_[a-f0-9]{32}|user:[a-f0-9]{32})$/.test(cand)) id = cand;
      }
    }
    if (!id) {
      id = 'g_' + crypto.randomBytes(16).toString('hex');
      setOwnerCookie(req, res, id);
    }
    ensureOwnerRow(id);
    req.ownerId = id;
    next();
  }

  const router = express.Router();
  const available = () => !!(config.smtpUrl && mailer);

  router.post('/request', async (req, res, next) => {
    try {
      if (!available()) return res.json({ available: false });
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) {
        return res.status(400).json({ error: { code: 'bad_email', message: 'Please enter a valid email address.' } });
      }
      const recent = db.prepare('SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?').get(email, Date.now() - 3600000).n;
      if (recent >= 5) {
        return res.status(429).json({ error: { code: 'rate_limited', message: 'Too many login emails requested. Please try again later.' } });
      }
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare('INSERT INTO login_tokens (token_hash, email, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)').run(sha256(token), email, Date.now() + TOKEN_TTL_MS, Date.now());
      const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
      const link = `${base}/api/auth/verify?token=${token}`;
      await mailer.sendMail({
        from: config.mailFrom, to: email, subject: 'Your GitThatBread login link',
        text: `Open this link within 15 minutes to sign in and keep your practice history:\n\n${link}\n\nIf you did not ask for this, ignore this email.`,
      });
      res.json({ available: true, sent: true });
    } catch (e) { next(Object.assign(new Error('Could not send the login email'), { status: 502, code: 'mail_error' })); }
  });

  router.get('/verify', (req, res) => {
    const token = String(req.query.token || '');
    const fail = () => res.redirect('/?login=failed');
    if (!/^[a-f0-9]{64}$/.test(token)) return fail();
    const row = db.prepare('SELECT email, expires_at, used FROM login_tokens WHERE token_hash = ?').get(sha256(token));
    if (!row || row.used || row.expires_at < Date.now()) return fail();
    db.prepare('UPDATE login_tokens SET used = 1 WHERE token_hash = ?').run(sha256(token));
    let user = db.prepare('SELECT id FROM users WHERE email = ?').get(row.email);
    if (!user) {
      user = { id: crypto.randomBytes(16).toString('hex') };
      db.prepare('INSERT INTO users (id, email, verified_at) VALUES (?, ?, ?)').run(user.id, row.email, Date.now());
    } else {
      db.prepare('UPDATE users SET verified_at = ? WHERE id = ?').run(Date.now(), user.id);
    }
    const newOwner = `user:${user.id}`;
    const guest = req.ownerId;
    if (guest && guest !== newOwner && guest.startsWith('g_')) {
      db.prepare('UPDATE sessions SET owner_id = ? WHERE owner_id = ?').run(newOwner, guest);
      db.prepare('UPDATE turns SET owner_id = ? WHERE owner_id = ?').run(newOwner, guest);
      db.prepare('DELETE FROM owners WHERE id = ?').run(guest);
    }
    ensureOwnerRow(newOwner);
    setOwnerCookie(req, res, newOwner);
    res.redirect('/?login=ok');
  });

  router.get('/me', (req, res) => {
    if (req.ownerId.startsWith('user:')) {
      const u = db.prepare('SELECT email FROM users WHERE id = ?').get(req.ownerId.slice(5));
      return res.json({ loggedIn: !!u, email: u ? u.email : null, login: available() });
    }
    res.json({ loggedIn: false, email: null, login: available() });
  });

  router.post('/logout', (req, res) => {
    const id = 'g_' + crypto.randomBytes(16).toString('hex');
    setOwnerCookie(req, res, id);
    ensureOwnerRow(id);
    res.json({ ok: true });
  });

  return { owner, router, setOwnerCookie, available };
}

function createMailer(config) {
  if (!config.smtpUrl) return null;
  const nodemailer = require('nodemailer');
  return nodemailer.createTransport(config.smtpUrl);
}

module.exports = { createAuth, createMailer, parseCookies, COOKIE };
