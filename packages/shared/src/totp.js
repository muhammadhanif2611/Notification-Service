import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Encodes a Buffer into RFC 4648 Base32 (without padding).
 * @param {Buffer} buffer
 * @returns {string}
 */
export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Decodes an RFC 4648 Base32 string into a Buffer.
 * @param {string} base32
 * @returns {Buffer}
 */
export function base32Decode(base32) {
  const cleaned = String(base32 || '').toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error('Invalid Base32 character in TOTP secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Generates a random Base32-encoded TOTP secret.
 * @param {number} [numBytes=20]
 * @returns {string}
 */
export function generateTotpSecret(numBytes = 20) {
  return base32Encode(crypto.randomBytes(numBytes));
}

/**
 * Builds an `otpauth://totp/...` URI compatible with Google Authenticator, Authy, 1Password, etc.
 * @param {{ secret: string, email: string, issuer?: string }} params
 * @returns {string}
 */
export function buildOtpAuthUri({ secret, email, issuer = 'Notification Gateway' }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Computes an RFC 6238 TOTP code for a given Base32 secret and timestamp.
 * @param {string} secret
 * @param {{ timestamp?: number, step?: number, digits?: number }} [options]
 * @returns {string}
 */
export function generateTotpCode(secret, { timestamp = Date.now(), step = 30, digits = 6 } = {}) {
  const key = base32Decode(secret);
  const counter = Math.floor(timestamp / 1000 / step);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(codeInt % 10 ** digits).padStart(digits, '0');
}

/**
 * Verifies a 6-digit TOTP code with +/- `window` time-step tolerance using timing-safe comparison.
 * @param {string} secret
 * @param {string} code
 * @param {{ window?: number, timestamp?: number, step?: number, digits?: number }} [options]
 * @returns {boolean}
 */
export function verifyTotpCode(secret, code, { window = 1, timestamp = Date.now(), step = 30, digits = 6 } = {}) {
  const normalized = String(code || '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;

  const providedBuf = Buffer.from(normalized, 'utf8');
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = generateTotpCode(secret, {
      timestamp: timestamp + offset * step * 1000,
      step,
      digits,
    });
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (candidateBuf.length === providedBuf.length && crypto.timingSafeEqual(candidateBuf, providedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Generates human-readable one-time MFA backup codes (`XXXX-XXXX`).
 * @param {number} [count=8]
 * @returns {string[]}
 */
export function generateBackupCodes(count = 8) {
  return Array.from({ length: count }, () => {
    const hex = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
  });
}
