'use strict';

const dns = require('node:dns');

try {
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // Ignore on runtimes where DNS order is locked.
}

const DEFAULT_SENDER_ID = 'WebSBA';
const MNOTIFY_CONCURRENCY = 5;

const GSM7_REGEX =
  /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

function normalizeSenderId(senderId) {
  const fallback = String(process.env.MNOTIFY_SENDER_ID || DEFAULT_SENDER_ID).trim() || DEFAULT_SENDER_ID;
  const clean = String(senderId || '').trim().slice(0, 11);
  return clean || fallback.slice(0, 11);
}

function normalizeGhanaPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10 && digits.startsWith('0')) {
    return `233${digits.slice(1)}`;
  }
  if (digits.length === 9 && /^[2-9]/.test(digits)) {
    return `233${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('233')) {
    return digits;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return digits;
  }
  return '';
}

function calculateSmsUnits(messageText = '') {
  const text = String(messageText ?? '');
  if (!text.trim()) return 0;
  const isGsm7 = GSM7_REGEX.test(text);
  const singleLimit = isGsm7 ? 160 : 70;
  const multiLimit = isGsm7 ? 153 : 67;
  if (text.length <= singleLimit) return 1;
  return Math.ceil(text.length / multiLimit);
}

function maskApiKey(apiKey = '') {
  const clean = String(apiKey ?? '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 4)}••••••${clean.slice(-4)}`;
}

function evaluateMnotifyResponse(upstreamOk, data = {}) {
  const status = String(data?.status ?? '').toLowerCase().trim();
  const code = String(data?.code ?? '').trim();
  const hasErrorStatus =
    status === 'error' ||
    status === 'failed' ||
    (status && status !== 'success' && status !== 'ok') ||
    (code && code !== '2000' && code !== '1000');

  const ok = Boolean(upstreamOk) && !hasErrorStatus;
  let errorMessage = '';
  if (!ok) {
    errorMessage =
      data?.message ||
      data?.error ||
      (status
        ? `mNotify rejected request (status: ${status}${code ? `, code: ${code}` : ''})`
        : 'mNotify gateway rejected request');
  }

  return {
    ok,
    status: status || (ok ? 'success' : 'error'),
    code,
    reason: errorMessage,
    errorMessage,
  };
}

async function verifyMnotifyCredentials(apiKey, senderId = '') {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    return {
      ok: false,
      keyValid: false,
      error: 'MNOTIFY_API_KEY is not configured.',
    };
  }

  let balRes;
  let balData = {};
  try {
    balRes = await fetch(
      `https://api.mnotify.com/api/balance/sms?key=${encodeURIComponent(cleanKey)}`,
      { method: 'GET', signal: AbortSignal.timeout(10000) }
    );
    try {
      balData = await balRes.json();
    } catch {
      balData = {};
    }
  } catch (err) {
    return {
      ok: false,
      keyValid: false,
      error: err?.message || 'Network error reaching mNotify.',
    };
  }

  if (!balRes.ok || String(balData?.status || '').toLowerCase() !== 'success') {
    return {
      ok: false,
      keyValid: false,
      error: balData?.message || `mNotify rejected API key (HTTP ${balRes.status}).`,
    };
  }

  const cleanSender = normalizeSenderId(senderId);
  let senderStatus = 'unchecked';
  let senderPurpose = '';

  if (cleanSender) {
    try {
      const sndRes = await fetch(
        `https://api.mnotify.com/api/senderid/status/?key=${encodeURIComponent(cleanKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sender_name: cleanSender }),
          signal: AbortSignal.timeout(10000),
        }
      );
      let sndData = {};
      try {
        sndData = await sndRes.json();
      } catch {
        sndData = {};
      }
      if (sndRes.ok && sndData?.summary) {
        senderStatus = String(sndData.summary.status || 'approved').toLowerCase();
        senderPurpose = String(sndData.summary.purpose || '');
      } else if (sndRes.status === 404) {
        senderStatus = 'not_found';
      } else {
        senderStatus = String(sndData?.message || 'unknown').toLowerCase();
      }
    } catch {
      senderStatus = 'check_failed';
    }
  }

  return {
    ok: true,
    keyValid: true,
    balance: Number(balData.balance ?? 0),
    bonus: Number(balData.bonus ?? 0),
    wallet: String(balData.wallet ?? '0'),
    senderId: cleanSender,
    senderStatus,
    senderPurpose,
    maskedKey: maskApiKey(cleanKey),
  };
}

async function sendMnotifyBatch(phones, text, sender, apiKey) {
  const recipientUnits = phones.length * Math.max(1, calculateSmsUnits(text));
  try {
    const upstream = await fetch(
      `https://api.mnotify.com/api/sms/quick?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: phones,
          sender,
          message: text,
          is_schedule: false,
          schedule_date: '',
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    let data = {};
    try {
      data = await upstream.json();
    } catch {
      data = {};
    }

    const evalResult = evaluateMnotifyResponse(upstream.ok, data);
    if (!evalResult.ok) {
      const reason = evalResult.errorMessage || evalResult.reason || `mNotify HTTP ${upstream.status}`;
      return { ok: false, phones, count: phones.length, creditsUsed: 0, mnotifyCreditLeft: null, reason };
    }

    const reportedUsed = Number(data?.summary?.credit_used);
    const creditsUsed =
      Number.isFinite(reportedUsed) && reportedUsed > 0 ? reportedUsed : recipientUnits;
    const rawCreditLeft = data?.summary?.credit_left;
    const mnotifyCreditLeft =
      rawCreditLeft === null || rawCreditLeft === undefined ? null : Number(rawCreditLeft);

    return {
      ok: true,
      phones,
      count: phones.length,
      creditsUsed,
      mnotifyCreditLeft: Number.isFinite(mnotifyCreditLeft) ? mnotifyCreditLeft : null,
      messageId: data?.summary?._id || '',
    };
  } catch (err) {
    const reason = err?.message || 'Network error reaching mNotify';
    return { ok: false, phones, count: phones.length, creditsUsed: 0, mnotifyCreditLeft: null, reason };
  }
}

module.exports = {
  DEFAULT_SENDER_ID,
  MNOTIFY_CONCURRENCY,
  GSM7_REGEX,
  normalizeSenderId,
  normalizeGhanaPhone,
  calculateSmsUnits,
  maskApiKey,
  evaluateMnotifyResponse,
  verifyMnotifyCredentials,
  sendMnotifyBatch,
};
