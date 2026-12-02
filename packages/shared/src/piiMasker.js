import crypto from 'node:crypto';

const SENSITIVE_KEY_PATTERN = /(otp|pin|pass|password|secret|token|apikey|api_key|cvv|nik|ktp)/i;
const OTP_CONTEXT_PATTERN = /\b(otp|kode|code|pin|passcode|verifikasi|verification)\b([^\d\n]{0,20})(\d{4,8})\b/gi;
const OTP_DETECT_REGEX = /\b(otp|kode|code|pin|passcode|verifikasi|verification)\b[^\d\n]{0,20}\d{4,8}\b/i;
const BEARER_JWT_PATTERN = /\bBearer\s+[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\b/gi;
const API_KEY_PATTERN = /\bngw_(?:prod|sand)_[A-Za-z0-9_]+\b/g;
const WEBHOOK_SECRET_PATTERN = /\bwhsec_[A-Za-z0-9+/=]+\b/g;

/**
 * Masks an email address (e.g. `budi@gmail.com` -> `bu***@gmail.com`).
 * @param {string} email
 * @returns {string}
 */
export function maskEmail(email) {
  const str = String(email || '').trim();
  const atIdx = str.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = str.slice(0, atIdx);
  const domain = str.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

/**
 * Masks a phone number while keeping country prefix and last 4 digits (e.g. `6281234567890` -> `6281*****7890`).
 * @param {string} phone
 * @returns {string}
 */
export function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length <= 6) return '***';
  return `${digits.slice(0, 4)}${'*'.repeat(Math.max(3, digits.length - 8))}${digits.slice(-4)}`;
}

/**
 * Masks recipient contact according to channel or format.
 * @param {string} recipient
 * @param {string} [channel]
 * @returns {string}
 */
export function maskRecipient(recipient, channel) {
  const value = String(recipient || '');
  if (!value) return '';
  if (channel?.toUpperCase() === 'EMAIL' || value.includes('@')) {
    return maskEmail(value);
  }
  return maskPhone(value);
}

/**
 * Masks OTP/PIN codes, Bearer JWTs, API keys, and webhook secrets inside free-form message text.
 * @param {string} text
 * @returns {string}
 */
export function maskSensitiveText(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(OTP_CONTEXT_PATTERN, (_m, kw, sep, code) => `${kw}${sep}${'*'.repeat(code.length)}`)
    .replace(BEARER_JWT_PATTERN, 'Bearer [REDACTED]')
    .replace(API_KEY_PATTERN, (key) => `${key.slice(0, 12)}***${key.slice(-4)}`)
    .replace(WEBHOOK_SECRET_PATTERN, 'whsec_[REDACTED]');
}

function redactObject(obj) {
  if (Array.isArray(obj)) return obj.map(redactObject);
  if (!obj || typeof obj !== 'object') return obj;

  const cloned = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEY_PATTERN.test(key) && value !== null && value !== undefined) {
      cloned[key] = '[REDACTED]';
    } else if (typeof value === 'object' && value !== null) {
      cloned[key] = redactObject(value);
    } else if (typeof value === 'string') {
      cloned[key] = maskSensitiveText(value);
    } else {
      cloned[key] = value;
    }
  }
  return cloned;
}

/**
 * Returns a PII-masked copy of a notification log payload before storing in `notification_logs`.
 * @param {object} payload
 * @returns {object}
 */
export function maskPayloadPii(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const masked = redactObject(payload);
  if (typeof masked.body === 'string') {
    masked.body = maskSensitiveText(masked.body);
  }
  if (typeof masked.subject === 'string') {
    masked.subject = maskSensitiveText(masked.subject);
  }
  return masked;
}

/**
 * Menyiapkan payload log untuk tabel `notification_logs` sesuai prinsip privasi (UU PDP):
 * - Secara default menerapkan masking PII via `maskPayloadPii`.
 * - Jika `redactBody === true` atau `REDACT_SENSITIVE_LOG_BODY === 'true'` pada pesan OTP/PIN,
 *   isi pesan plaintext diganti placeholder dan hanya hash SHA-256 pendek yang disimpan untuk audit.
 * @param {object} payload
 * @param {{ redactBody?: boolean }} [options]
 * @returns {object}
 */
export function prepareLogPayload(payload, { redactBody = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload;

  const masked = maskPayloadPii(payload);
  const envRedactOtp = process.env.REDACT_SENSITIVE_LOG_BODY === 'true';
  const containsSensitiveCode = typeof payload.body === 'string' && OTP_DETECT_REGEX.test(payload.body);

  if (!redactBody && !(envRedactOtp && containsSensitiveCode)) {
    return masked;
  }

  const bodyHash = typeof payload.body === 'string' && payload.body
    ? crypto.createHash('sha256').update(payload.body).digest('hex').slice(0, 16)
    : null;

  const redactedVariables = payload.variables && typeof payload.variables === 'object'
    ? Object.fromEntries(Object.keys(payload.variables).map((k) => [k, '[REDACTED]']))
    : undefined;

  return {
    ...masked,
    body: '[REDACTED_BY_PRIVACY_POLICY]',
    ...(redactedVariables !== undefined ? { variables: redactedVariables } : {}),
    bodyHash,
    privacyRedacted: true,
  };
}
