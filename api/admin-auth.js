'use strict';

const {
  getAuthConfig,
  verifyCredentials,
  createSessionToken,
  getAuthenticatedAdmin,
  setSessionCookie,
  clearSessionCookie,
} = require('./_auth');
const { normalizeSenderId } = require('./_mnotify');

function parseBody(req) {
  if (!req || req.body === undefined || req.body === null) return {};
  if (typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return {};
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'GET') {
    const authConfig = getAuthConfig();
    const session = getAuthenticatedAdmin(req);
    return res.status(200).json({
      ok: true,
      authenticated: Boolean(session),
      username: session ? session.username : null,
      envConfigured: {
        hasAdminPassword: authConfig.isConfigured,
        hasMnotifyKey: Boolean(String(process.env.MNOTIFY_API_KEY || '').trim()),
      },
      defaultSenderId: normalizeSenderId(),
    });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const body = parseBody(req);
  const action = String(body.action || 'login').trim().toLowerCase();

  if (action === 'logout') {
    clearSessionCookie(req, res);
    return res.status(200).json({ ok: true, authenticated: false });
  }

  if (action !== 'login') {
    return res.status(400).json({ ok: false, error: `Unsupported action: ${action}` });
  }

  const authConfig = getAuthConfig();
  const check = verifyCredentials(body.username, body.password);

  if (check.notConfigured) {
    return res.status(503).json({
      ok: false,
      error: 'Admin login is not configured yet. Set ADMIN_PASSWORD in Vercel Environment Variables.',
    });
  }

  if (!check.ok) {
    return res.status(401).json({
      ok: false,
      error: 'Invalid username or password.',
    });
  }

  const token = createSessionToken(authConfig.username);
  setSessionCookie(req, res, token);

  return res.status(200).json({
    ok: true,
    authenticated: true,
    username: authConfig.username,
  });
};
