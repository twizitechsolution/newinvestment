'use strict';

const crypto = require('node:crypto');

/**
 * Send a signed HMAC-SHA256 event to Pulse WhatsApp.
 * Zero external dependencies — uses built-in Node crypto and global fetch.
 * Never throws or blocks user checkout/payment callbacks.
 */
async function sendPulseEvent(path, payload) {
  if (process.env.PULSE_ENABLED !== 'true') {
    return null;
  }

  const baseUrl = String(process.env.PULSE_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.PULSE_API_KEY || '').trim();
  const secret = String(process.env.PULSE_WEBHOOK_SECRET || '').trim();

  if (!baseUrl || !apiKey || !secret) {
    return null;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const rawBody = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');

    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'X-Timestamp': timestamp,
        'X-Signature': signature,
      },
      body: rawBody,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.clone().text().catch(() => '');
      console.warn(`[PulseClient] ${path} responded with HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 300)}` : ''}`);
    }

    return res;
  } catch (err) {
    console.warn(`[PulseClient] Failed to send ${path}:`, err && err.message ? err.message : err);
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizePhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return raw;
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return `+${digits}`;
}

function trackPendingCheckout({
  orderId,
  customerName,
  phone,
  email = '',
  planName = 'Wallet Recharge',
  amount,
  currency = 'INR',
  recoveryUrl,
  whatsappConsent = true,
}) {
  const numAmount = Number(amount);
  const payload = {
    externalCartId: String(orderId),
    customerName: String(customerName || ''),
    phone: normalizePhone(phone),
    items: [{ name: String(planName || 'Wallet Recharge'), quantity: 1, price: numAmount }],
    cartTotal: numAmount,
    currency: String(currency || 'INR'),
    recoveryUrl: String(recoveryUrl || ''),
    whatsappConsent: Boolean(whatsappConsent),
  };
  const cleanEmail = String(email || '').trim();
  if (cleanEmail) {
    payload.email = cleanEmail;
  }
  return sendPulseEvent('/api/v1/ingest/cart', payload);
}

function trackOrderCompleted({
  cartId,
  orderId,
  amount,
  currency = 'INR',
  phone,
}) {
  return sendPulseEvent('/api/v1/ingest/order-complete', {
    externalCartId: String(cartId || orderId),
    externalOrderId: String(orderId),
    orderTotal: Number(amount),
    currency: String(currency || 'INR'),
    phone: normalizePhone(phone),
  });
}

module.exports = {
  sendPulseEvent,
  trackPendingCheckout,
  trackOrderCompleted,
};
