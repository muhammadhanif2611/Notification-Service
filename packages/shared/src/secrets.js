import fs from 'node:fs';

const DEFAULT_FILE_SECRET_NAMES = [
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'AES_ENCRYPTION_KEY',
  'AES_ENCRYPTION_KEYS',
  'INTERNAL_SERVICE_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
  'REDIS_PASSWORD',
];

const WEAK_JWT_DEFAULTS = new Set([
  'notification_gateway_secret_key_2026',
  'ganti-dengan-secret-key-yang-kuat-min-32-karakter',
]);

const WEAK_INTERNAL_DEFAULTS = new Set([
  'dev_internal_service_secret_change_in_production_2026',
]);

/**
 * Loads secrets from `<NAME>_FILE` paths (e.g. Docker/Kubernetes/Secret Manager mounts)
 * into `process.env[NAME]` when `process.env[NAME]` is not already set.
 * @param {string[]} [names]
 */
export function loadFileSecrets(names = DEFAULT_FILE_SECRET_NAMES) {
  for (const name of names) {
    if (process.env[name]) continue;
    const filePath = process.env[`${name}_FILE`];
    if (!filePath) continue;
    try {
      if (fs.existsSync(filePath)) {
        const value = fs.readFileSync(filePath, 'utf8').trim();
        if (value) process.env[name] = value;
      }
    } catch {
      // Ignore unreadable secret files here; validateSecuritySecrets reports missing secrets.
    }
  }
}

/**
 * Parses AES key ring string/JSON (`v1:<64hex>,v2:<64hex>` or `{"v1":"..."}`).
 * @param {string} raw
 * @returns {Record<string, string>}
 */
function parseAesKeyMap(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  }
  const map = {};
  for (const entry of trimmed.split(',')) {
    const idx = entry.indexOf(':');
    if (idx <= 0) continue;
    const version = entry.slice(0, idx).trim();
    const hex = entry.slice(idx + 1).trim();
    if (version && hex) map[version] = hex;
  }
  return map;
}

/**
 * Validates required cryptographic and service secrets (fail-fast in production).
 * @param {object} [options]
 * @param {boolean} [options.requireAes=true]
 * @param {boolean} [options.requireJwt=true]
 * @param {boolean} [options.requireInternal=true]
 * @param {object} [options.logger]
 */
export function validateSecuritySecrets({
  requireAes = true,
  requireJwt = true,
  requireInternal = true,
  logger = console,
} = {}) {
  loadFileSecrets();
  const isProd = process.env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  if (requireJwt) {
    const jwtSecret = process.env.JWT_SECRET?.trim() || '';
    if (!jwtSecret || WEAK_JWT_DEFAULTS.has(jwtSecret) || jwtSecret.length < 32) {
      const msg = 'JWT_SECRET must be set to a strong non-default secret (>= 32 chars).';
      if (isProd) errors.push(msg);
      else warnings.push(msg);
    }
  }

  if (requireAes) {
    const singleKey = process.env.AES_ENCRYPTION_KEY?.trim() || '';
    const keyRing = parseAesKeyMap(process.env.AES_ENCRYPTION_KEYS);
    const activeVersion = process.env.AES_KEY_VERSION?.trim() || 'v1';
    const activeHex = keyRing[activeVersion] || singleKey;
    const hexValid = /^[0-9a-fA-F]{64}$/.test(activeHex || '');
    const allRingValid = Object.values(keyRing).every((h) => /^[0-9a-fA-F]{64}$/.test(String(h)));
    if (!hexValid || !allRingValid) {
      const msg = 'AES_ENCRYPTION_KEY (or active entry in AES_ENCRYPTION_KEYS) must be a valid 64-char hex string (32 bytes).';
      if (isProd) errors.push(msg);
      else warnings.push(msg);
    }
  }

  if (requireInternal) {
    const internalSecret = process.env.INTERNAL_SERVICE_SECRET?.trim() || '';
    if (!internalSecret || WEAK_INTERNAL_DEFAULTS.has(internalSecret) || internalSecret.length < 32) {
      const msg = 'INTERNAL_SERVICE_SECRET must be set to a strong non-default secret (>= 32 chars).';
      if (isProd) errors.push(msg);
      else warnings.push(msg);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Security configuration error (fail-fast in production):\n- ${errors.join('\n- ')}`);
  }

  if (warnings.length > 0 && logger?.warn) {
    logger.warn(`[security] Development fallback secrets active: ${warnings.join(' | ')}`);
  }
}
