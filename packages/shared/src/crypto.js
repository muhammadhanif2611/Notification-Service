import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { loadFileSecrets } from './secrets.js';

const DEV_JWT_FALLBACK = 'notification_gateway_secret_key_2026';
const DEV_AES_KEY_HEX = crypto.scryptSync('notification_gateway_dev_key', 'salt', 32).toString('hex');

function getJwtSecret() {
  loadFileSecrets(['JWT_SECRET']);
  const secret = process.env.JWT_SECRET?.trim() || '';
  if (process.env.NODE_ENV === 'production') {
    if (!secret || secret === DEV_JWT_FALLBACK || secret.length < 32) {
      throw new Error('JWT_SECRET must be configured with >= 32 characters in production.');
    }
    return secret;
  }
  return secret || DEV_JWT_FALLBACK;
}

function getJwtRefreshSecret() {
  loadFileSecrets(['JWT_REFRESH_SECRET']);
  const explicit = process.env.JWT_REFRESH_SECRET?.trim();
  if (explicit) return explicit;
  return crypto.createHash('sha256').update(`${getJwtSecret()}:refresh`).digest('hex');
}

function parseAesKeyRing() {
  loadFileSecrets(['AES_ENCRYPTION_KEY', 'AES_ENCRYPTION_KEYS']);
  const ring = new Map();
  const activeVersion = process.env.AES_KEY_VERSION?.trim() || 'v1';

  const rawRing = process.env.AES_ENCRYPTION_KEYS?.trim();
  if (rawRing) {
    if (rawRing.startsWith('{')) {
      const parsed = JSON.parse(rawRing);
      for (const [ver, hex] of Object.entries(parsed)) {
        if (/^[0-9a-fA-F]{64}$/.test(String(hex))) {
          ring.set(ver.trim(), Buffer.from(hex, 'hex'));
        }
      }
    } else {
      for (const entry of rawRing.split(',')) {
        const idx = entry.indexOf(':');
        if (idx <= 0) continue;
        const ver = entry.slice(0, idx).trim();
        const hex = entry.slice(idx + 1).trim();
        if (/^[0-9a-fA-F]{64}$/.test(hex)) {
          ring.set(ver, Buffer.from(hex, 'hex'));
        }
      }
    }
  }

  const singleHex = process.env.AES_ENCRYPTION_KEY?.trim();
  if (singleHex && /^[0-9a-fA-F]{64}$/.test(singleHex) && !ring.has(activeVersion)) {
    ring.set(activeVersion, Buffer.from(singleHex, 'hex'));
  }

  if (ring.size === 0) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('AES_ENCRYPTION_KEY (64 hex chars) must be configured in production.');
    }
    ring.set(activeVersion, Buffer.from(DEV_AES_KEY_HEX, 'hex'));
  }

  const activeKey = ring.get(activeVersion) || ring.values().next().value;
  return { activeVersion, activeKey, ring };
}

/**
 * Returns the active AES-256-GCM key and its version identifier.
 * @returns {{ version: string, key: Buffer }}
 */
export function getActiveAesKey() {
  const { activeVersion, activeKey } = parseAesKeyRing();
  return { version: activeVersion, key: activeKey };
}

/**
 * Encrypts plaintext using AES-256-GCM with the active key version.
 * @param {string} plaintext
 * @returns {{ encryptedData: string, iv: string, authTag: string, keyVersion: string }}
 */
export function encryptAES(plaintext) {
  const { version, key } = getActiveAesKey();
  const initializationVector = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, initializationVector);
  const encryptedBuffer = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    encryptedData: encryptedBuffer.toString('hex'),
    iv: initializationVector.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex'),
    keyVersion: version,
  };
}

function decryptWithKey(key, encryptedData, iv, authTag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(authTag, 'hex'));
  const decryptedBuffer = Buffer.concat([
    decipher.update(Buffer.from(encryptedData, 'hex')),
    decipher.final(),
  ]);
  return decryptedBuffer.toString('utf8');
}

/**
 * Decrypts AES-256-GCM ciphertext, trying the specified `keyVersion` first and
 * falling back across the configured key ring for seamless key rotation.
 * @param {{ encryptedData: string, iv: string, authTag: string, keyVersion?: string }} params
 * @returns {string}
 */
export function decryptAES({ encryptedData, iv, authTag, keyVersion }) {
  const { ring } = parseAesKeyRing();
  const orderedKeys = [];

  if (keyVersion && ring.has(keyVersion)) {
    orderedKeys.push(ring.get(keyVersion));
  }
  for (const [ver, key] of ring.entries()) {
    if (ver !== keyVersion) orderedKeys.push(key);
  }

  let lastError = null;
  for (const key of orderedKeys) {
    try {
      return decryptWithKey(key, encryptedData, iv, authTag);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Failed to decrypt AES-256-GCM payload');
}

/**
 * Encrypts a string into compact portable format `enc:<version>:<iv>:<authTag>:<ciphertext>`.
 * Returns empty/null values unchanged.
 * @param {string|null|undefined} plaintext
 * @returns {string|null|undefined}
 */
export function encryptCompact(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;
  const str = String(plaintext);
  if (str.startsWith('enc:')) return str;
  const { encryptedData, iv, authTag, keyVersion } = encryptAES(str);
  return `enc:${keyVersion}:${iv}:${authTag}:${encryptedData}`;
}

/**
 * Decrypts a compact `enc:<version>:<iv>:<authTag>:<ciphertext>` string.
 * Non-prefixed values are returned as-is for backward compatibility with legacy plaintext rows.
 * @param {string|null|undefined} value
 * @returns {string|null|undefined}
 */
export function decryptCompact(value) {
  if (typeof value !== 'string' || !value.startsWith('enc:')) return value;
  const parts = value.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed encrypted payload format');
  }
  const [, keyVersion, iv, authTag, encryptedData] = parts;
  return decryptAES({ encryptedData, iv, authTag, keyVersion });
}

// Generate HMAC SHA-256 signature untuk verifikasi webhook (LEGACY — hex dari JSON body)
export function generateWebhookSignature(payload, secret) {
  const dataString = typeof payload === 'object' ? JSON.stringify(payload) : payload;
  return crypto.createHmac('sha256', secret).update(dataString).digest('hex');
}

// === Skema signature ala Resend/Svix ===
export function generateWebhookSecret() {
  return 'whsec_' + crypto.randomBytes(24).toString('base64');
}

export function generateWebhookMessageId() {
  return `msg_${crypto.randomBytes(16).toString('hex')}`;
}

export function getWebhookSecretBytes(secret) {
  if (secret.startsWith('whsec_')) {
    return Buffer.from(secret.slice('whsec_'.length), 'base64');
  }
  return Buffer.from(secret, 'utf8');
}

export function signWebhookPayload({ id, timestamp, body, secret }) {
  const key = getWebhookSecretBytes(secret);
  const digest = crypto.createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return `v1,${digest}`;
}

// Generasi hash aman untuk password atau API Key
export async function hashApiKey(rawText) {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(rawText, salt);
}

// Verifikasi kaitan teks asli dengan hash bcrypt
export async function verifyApiKey(rawText, hashedText) {
  return bcrypt.compare(rawText, hashedText);
}

// Generate API Key mentah dengan prefix environment dan project slug
export function generateRawApiKey(environment = 'prod', projectSlug = 'app') {
  const prefix = environment === 'prod' ? 'ngw_prod_' : 'ngw_sand_';
  const randomHexBytes = crypto.randomBytes(24).toString('hex');
  const sanitizedSlug = projectSlug.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${prefix}${sanitizedSlug}_${randomHexBytes}`;
}

export function extractKeyPreview(rawApiKey) {
  return rawApiKey.slice(-8);
}

export function normalizeWhatsAppNumber(rawNumber) {
  const digitsOnly = String(rawNumber).replace(/\D/g, '');
  return digitsOnly.startsWith('0') ? `62${digitsOnly.slice(1)}` : digitsOnly;
}

/**
 * Generates a short-lived JWT access token (`15m` default) with unique `jti`.
 * @param {object} payload
 * @param {string} [expiresIn]
 * @returns {string}
 */
export function generateAuthToken(payload, expiresIn = process.env.JWT_ACCESS_TTL || '15m') {
  return jwt.sign(
    { ...payload, type: 'access', jti: crypto.randomUUID() },
    getJwtSecret(),
    { expiresIn }
  );
}

/**
 * Generates a refresh JWT token (`7d` default) signed with dedicated refresh secret.
 * @param {object} payload
 * @param {string} [expiresIn]
 * @returns {string}
 */
export function generateRefreshToken(payload, expiresIn = process.env.JWT_REFRESH_TTL || '7d') {
  return jwt.sign(
    { ...payload, type: 'refresh', jti: crypto.randomUUID() },
    getJwtRefreshSecret(),
    { expiresIn }
  );
}

/**
 * Generates a short-lived MFA challenge token (`5m` default) used between password check and TOTP step.
 * @param {object} payload
 * @param {string} [expiresIn='5m']
 * @returns {string}
 */
export function generateMfaChallengeToken(payload, expiresIn = '5m') {
  return jwt.sign(
    { ...payload, type: 'mfa_pending', jti: crypto.randomUUID() },
    getJwtSecret(),
    { expiresIn }
  );
}

/**
 * Verifies an access JWT token. Rejects refresh and MFA challenge tokens.
 * @param {string} token
 * @returns {object|null}
 */
export function verifyAuthToken(token) {
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (decoded?.type === 'refresh' || decoded?.type === 'mfa_pending') return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Verifies a refresh JWT token.
 * @param {string} token
 * @returns {object|null}
 */
export function verifyRefreshToken(token) {
  try {
    const decoded = jwt.verify(token, getJwtRefreshSecret());
    if (decoded?.type !== 'refresh') return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Verifies an MFA pending challenge token.
 * @param {string} token
 * @returns {object|null}
 */
export function verifyMfaChallengeToken(token) {
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (decoded?.type !== 'mfa_pending') return null;
    return decoded;
  } catch {
    return null;
  }
}
