import { createLogger, maskRecipient } from '@notification-gateway/shared';
import { sendBaileysTextMessage } from './session.js';

const logger = createLogger('dispatch-service');

const projectChains = new Map();
const lastSentAt = new Map();

function readDelayRangeMs() {
  const minRaw = parseInt(process.env.WA_MIN_DELAY_MS ?? '1500', 10);
  const maxRaw = parseInt(process.env.WA_MAX_DELAY_MS ?? '3500', 10);
  const minMs = Number.isFinite(minRaw) && minRaw >= 0 ? minRaw : 1500;
  const maxMs = Number.isFinite(maxRaw) && maxRaw >= minMs ? maxRaw : Math.max(minMs, 3500);
  return { minMs, maxMs };
}

/**
 * Menghitung jeda acak antar pesan WhatsApp untuk mengurangi risiko spam ban.
 */
export function computePacingDelayMs({ minMs = 1500, maxMs = 3500, elapsedMs = 0, random = Math.random } = {}) {
  if (maxMs <= 0) return 0;
  const low = Math.max(0, minMs);
  const high = Math.max(low, maxMs);
  const targetDelay = low + Math.floor(random() * (high - low + 1));
  return Math.max(0, targetDelay - Math.max(0, elapsedMs));
}

/**
 * Menjalankan pengiriman Baileys secara berurutan per `projectId` dengan jeda acak
 * agar pengiriman paralel / broadcast tidak menembak WhatsApp sekaligus.
 */
export function scheduleProjectPacing(projectId, taskFn, { minMs, maxMs, sleepFn } = {}) {
  const key = projectId || 'default';
  const defaults = readDelayRangeMs();
  const effectiveMin = minMs ?? defaults.minMs;
  const effectiveMax = maxMs ?? defaults.maxMs;
  const waiter = sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const previous = projectChains.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    const prevTimestamp = lastSentAt.get(key) || 0;
    const elapsedMs = prevTimestamp > 0 ? Date.now() - prevTimestamp : effectiveMax;
    const delayMs = prevTimestamp > 0
      ? computePacingDelayMs({ minMs: effectiveMin, maxMs: effectiveMax, elapsedMs })
      : 0;
    if (delayMs > 0) {
      await waiter(delayMs);
    }
    try {
      return await taskFn();
    } finally {
      lastSentAt.set(key, Date.now());
    }
  });

  const tail = current.catch(() => {}).finally(() => {
    if (projectChains.get(key) === tail) {
      projectChains.delete(key);
    }
  });
  projectChains.set(key, tail);

  return current;
}

/**
 * Mengklasifikasikan error resmi Meta WhatsApp Business Cloud API untuk hard-bounce suppression.
 */
export function classifyCloudApiError(status, errBody) {
  const apiErr = errBody?.error || {};
  const code = Number(apiErr.code);
  const message = apiErr.message || `WhatsApp Cloud API failed (HTTP ${status})`;
  const error = new Error(message);
  error.statusCode = status;
  if ([131026, 131030, 100].includes(code)) {
    error.isHardBounce = true;
  }
  return error;
}

async function sendWhatsAppCloudApi({ recipient, body }) {
  const phoneNumberId = process.env.WA_CLOUD_PHONE_NUMBER_ID?.trim();
  const accessToken = process.env.WA_CLOUD_ACCESS_TOKEN?.trim();
  if (!phoneNumberId || !accessToken) {
    throw new Error('WHATSAPP_PROVIDER=cloud_api membutuhkan WA_CLOUD_PHONE_NUMBER_ID dan WA_CLOUD_ACCESS_TOKEN.');
  }

  const normalizedPhone = String(recipient || '').replace(/\D/g, '');
  const response = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: normalizedPhone,
      type: 'text',
      text: { body: String(body || '') },
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw classifyCloudApiError(response.status, data);
  }

  return {
    success: true,
    providerMessageId: data?.messages?.[0]?.id || `wamid.cloud.${Date.now()}`
  };
}

/**
 * Mengirim pesan WhatsApp via Meta Cloud API (jika WHATSAPP_PROVIDER=cloud_api)
 * atau Baileys dengan anti-ban pacing ter-serialisasi per project.
 * @param {{ projectId: string, recipient: string, body: string, isSandbox: boolean }} params
 * @returns {Promise<{ success: boolean, providerMessageId: string }>}
 */
export async function sendWhatsApp({ projectId, recipient, body, isSandbox }) {
  if (isSandbox) {
    logger.info({ projectId, recipient: maskRecipient(recipient, 'WHATSAPP') }, '[SANDBOX] WhatsApp simulated');
    return { success: true, providerMessageId: `baileys.sandbox.${Date.now()}` };
  }

  if (process.env.WHATSAPP_PROVIDER === 'cloud_api') {
    return sendWhatsAppCloudApi({ recipient, body });
  }

  return scheduleProjectPacing(projectId, () => sendBaileysTextMessage({ projectId, recipient, body }));
}
