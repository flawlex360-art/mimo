'use strict';

const { requireAdmin } = require('./_auth');
const {
  MNOTIFY_CONCURRENCY,
  normalizeSenderId,
  normalizeGhanaPhone,
  calculateSmsUnits,
  verifyMnotifyCredentials,
  sendMnotifyBatch,
} = require('./_mnotify');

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

function normalizeMessages(body) {
  const rawList = Array.isArray(body.messages)
    ? body.messages
    : body.to || body.phone
      ? [{ to: body.to || body.phone, name: body.name || '', text: body.text || body.message || '' }]
      : [];

  return rawList
    .map((m) => ({
      rawTo: String(m?.to || m?.phone || '').trim(),
      to: normalizeGhanaPhone(m?.to || m?.phone || ''),
      name: String(m?.name || '').trim(),
      text: String(m?.text || m?.message || '').trim(),
    }))
    .filter((m) => m.to.length >= 10 && m.text.length > 0);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const session = requireAdmin(req, res);
  if (!session) return;

  const apiKey = String(process.env.MNOTIFY_API_KEY || '').trim();
  const defaultSender = normalizeSenderId(process.env.MNOTIFY_SENDER_ID || 'WebSBA');

  if (req.method === 'GET') {
    if (!apiKey) {
      return res.status(200).json({
        ok: true,
        configured: false,
        senderId: defaultSender,
        error: 'MNOTIFY_API_KEY is not set in Vercel Environment Variables.',
      });
    }

    const result = await verifyMnotifyCredentials(apiKey, defaultSender);
    return res.status(200).json({
      ...result,
      configured: result.ok,
    });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const body = parseBody(req);
  const action = String(body.action || 'send').trim().toLowerCase();

  if (action === 'verify') {
    if (!apiKey) {
      return res.status(503).json({
        ok: false,
        keyValid: false,
        error: 'MNOTIFY_API_KEY is not set in Vercel Environment Variables.',
      });
    }
    const targetSender = normalizeSenderId(body.senderId || defaultSender);
    const result = await verifyMnotifyCredentials(apiKey, targetSender);
    return res.status(result.ok ? 200 : 400).json(result);
  }

  if (action !== 'send') {
    return res.status(400).json({ ok: false, error: `Unsupported action: ${action}` });
  }

  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: 'MNOTIFY_API_KEY is not set in Vercel Environment Variables.',
    });
  }

  const sender = normalizeSenderId(body.senderId || defaultSender);
  if (!sender) {
    return res.status(400).json({
      ok: false,
      error: 'A valid Sender ID (max 11 characters) is required.',
    });
  }

  const validMessages = normalizeMessages(body);
  if (validMessages.length === 0) {
    return res.status(400).json({
      ok: false,
      error: 'Provide at least one valid phone number and message text.',
    });
  }

  if (validMessages.length > 250) {
    return res.status(400).json({
      ok: false,
      error: 'Batch limit exceeded (max 250 recipients per request).',
    });
  }

  const totalUnitsRequired = validMessages.reduce(
    (sum, item) => sum + Math.max(1, calculateSmsUnits(item.text)),
    0
  );

  // Deduplicate identical (phone, text) pairs and group identical texts into batches
  const seenPairs = new Set();
  const groupedByText = new Map();
  for (const item of validMessages) {
    const pairKey = `${item.to}::${item.text}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    if (!groupedByText.has(item.text)) groupedByText.set(item.text, []);
    groupedByText.get(item.text).push(item.to);
  }

  const batches = Array.from(groupedByText.entries());
  const failures = [];
  let sentCount = 0;
  let failedCount = 0;
  let creditsConsumed = 0;
  let latestMnotifyCreditLeft = null;

  for (let i = 0; i < batches.length; i += MNOTIFY_CONCURRENCY) {
    const slice = batches.slice(i, i + MNOTIFY_CONCURRENCY);
    const results = await Promise.all(
      slice.map(([text, phones]) => sendMnotifyBatch(phones, text, sender, apiKey))
    );
    for (const r of results) {
      if (r.ok) {
        sentCount += r.count;
        creditsConsumed += Number(r.creditsUsed) || 0;
        if (r.mnotifyCreditLeft !== null && r.mnotifyCreditLeft !== undefined) {
          latestMnotifyCreditLeft = r.mnotifyCreditLeft;
        }
      } else {
        failedCount += r.count;
        for (const p of r.phones) {
          failures.push({ to: p, reason: r.reason });
        }
      }
    }
  }

  const httpStatus = sentCount > 0 ? 200 : 502;
  return res.status(httpStatus).json({
    ok: sentCount > 0,
    provider: 'mnotify',
    senderId: sender,
    sentCount,
    failedCount,
    creditsConsumed,
    totalUnitsRequired,
    latestMnotifyCreditLeft,
    failures,
  });
};
