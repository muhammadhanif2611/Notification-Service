import crypto from 'node:crypto';
import { loadFileSecrets } from './secrets.js';

const DEV_INTERNAL_SECRET = 'dev_internal_service_secret_change_in_production_2026';

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

/**
 * Returns the shared secret for Gateway -> Microservice authentication.
 * Fails fast in production if missing or shorter than 32 characters.
 * @returns {string}
 */
export function getInternalServiceSecret() {
  loadFileSecrets(['INTERNAL_SERVICE_SECRET']);
  const secret = process.env.INTERNAL_SERVICE_SECRET?.trim() || '';
  if (process.env.NODE_ENV === 'production') {
    if (!secret || secret === DEV_INTERNAL_SECRET || secret.length < 32) {
      throw new Error('INTERNAL_SERVICE_SECRET must be configured (>= 32 chars) in production.');
    }
    return secret;
  }
  return secret || DEV_INTERNAL_SECRET;
}

/**
 * Headers attached by Gateway Service when proxying requests to downstream services.
 * @returns {{ 'x-internal-secret': string }}
 */
export function getInternalAuthHeaders() {
  return { 'x-internal-secret': getInternalServiceSecret() };
}

/**
 * Express middleware verifying `x-internal-secret` using timing-safe comparison.
 * Prevents direct bypass of Gateway authentication & RBAC on internal microservice ports.
 * @param {{ exemptPaths?: string[] }} [options]
 */
export function requireInternalAuth({ exemptPaths = ['/health'] } = {}) {
  return (req, res, next) => {
    if (exemptPaths.includes(req.path)) return next();

    const provided = req.headers['x-internal-secret'];
    if (typeof provided !== 'string' || !provided) {
      return res.status(403).json({
        success: false,
        error: { code: 'INTERNAL_AUTH_REQUIRED', message: 'Direct access to internal service is forbidden.' },
      });
    }

    const expected = getInternalServiceSecret();
    if (!crypto.timingSafeEqual(sha256(provided), sha256(expected))) {
      return res.status(403).json({
        success: false,
        error: { code: 'INTERNAL_AUTH_INVALID', message: 'Invalid internal service credentials.' },
      });
    }

    return next();
  };
}
