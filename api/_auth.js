'use strict';

const crypto = require('node:crypto');

const COOKIE_NAME = 'flawlex_admin_session';
const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const DEFAULT_ADMIN_USERNAME = 'eli@flawlex.online';

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

function getAuthConfig() {
  const username = String(process.env.ADMIN_USERNAME || DEFAULT_ADMIN_USERNAME).trim() || DEFAULT_ADMIN_USERNAME;
  const password = String(process.env.ADMIN_PASSWORD || '').trim();
  const explicitSecret = String(process.env.ADMIN_SESSION_SECRET || '').trim();
  const secret =
    explicitSecret ||
    (password
      ? crypto.createHash('sha256').update(`flawlex-session:${password}`, 'utf8').digest('hex')
      : '');

  return {
    username,
    password,
    secret,
    isConfigured: Boolean(password),
  };
}

function verifyCredentials(inputUser, inputPass) {
  const config = getAuthConfig();
  if (!config.isConfigured) {
    return { ok: false, notConfigured: true };
  }

  const userOk = String(inputUser || '').trim().toLowerCase() === config.username.toLowerCase();
  const passOk = safeEqual(String(inputPass || '').trim(), config.password);
  return {
    ok: userOk && passOk,
    notConfigured: false,
    username: config.username,
  };
}

function createSessionToken(username) {
  const config = getAuthConfig();
  if (!config.secret) {
    throw new Error('Admin session secret is not configured.');
  }

  const now = Math.floor(Date.now() / 1000);
  const payloadObj = {
    sub: String(username || config.username),
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.secret)
    .update(payload, 'utf8')
    .digest('base64url');

  return `${payload}.${signature}`;
}

function verifySessionToken(token) {
  const config = getAuthConfig();
  if (!config.secret || !token || typeof token !== 'string') {
    return { valid: false };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false };
  }

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return { valid: false };
  }

  const expectedSig = crypto
    .createHmac('sha256', config.secret)
    .update(payloadB64, 'utf8')
    .digest();

  let actualSig;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return { valid: false };
  }

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return { valid: false };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false };
  }

  const now = Math.floor(Date.now() / 1000);
  if (!payload || !payload.sub || typeof payload.exp !== 'number' || payload.exp <= now) {
    return { valid: false };
  }

  return { valid: true, username: String(payload.sub), exp: payload.exp };
}

function parseCookies(req) {
  const header = req && req.headers ? req.headers.cookie : '';
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;

  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function getAuthenticatedAdmin(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;

  const result = verifySessionToken(token);
  return result.valid ? result : null;
}

function isSecureRequest(req) {
  if (process.env.VERCEL) return true;
  const proto = req && req.headers ? req.headers['x-forwarded-proto'] : '';
  return String(proto || '').split(',')[0].trim().toLowerCase() === 'https';
}

function appendSetCookie(res, cookieValue) {
  const existing = res.getHeader ? res.getHeader('Set-Cookie') : undefined;
  if (!existing) {
    res.setHeader('Set-Cookie', cookieValue);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieValue]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieValue]);
  }
}

function setSessionCookie(req, res, token) {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecureRequest(req)) {
    attrs.push('Secure');
  }
  appendSetCookie(res, attrs.join('; '));
}

function clearSessionCookie(req, res) {
  const attrs = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    attrs.push('Secure');
  }
  appendSetCookie(res, attrs.join('; '));
}

function requireAdmin(req, res) {
  const session = getAuthenticatedAdmin(req);
  if (!session) {
    res.status(401).json({ ok: false, error: 'Unauthorized. Please sign in.' });
    return null;
  }
  return session;
}

module.exports = {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  DEFAULT_ADMIN_USERNAME,
  sha256Buf,
  safeEqual,
  getAuthConfig,
  verifyCredentials,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  getAuthenticatedAdmin,
  setSessionCookie,
  clearSessionCookie,
  requireAdmin,
};
