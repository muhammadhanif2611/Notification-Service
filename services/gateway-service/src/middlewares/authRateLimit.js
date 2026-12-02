import { checkRateLimit, extractClientIp, createLogger } from '@notification-gateway/shared';
import { config } from '../config/env.js';

const logger = createLogger('gateway-service:auth-rate-limit');
const memoryWindows = new Map();

function checkMemoryWindow(key, limit, windowMs) {
  const now = Date.now();
  const windowId = Math.floor(now / windowMs);
  const fullKey = `${key}:${windowId}`;
  const current = (memoryWindows.get(fullKey) || 0) + 1;
  memoryWindows.set(fullKey, current);

  // Prune stale keys periodically
  if (memoryWindows.size > 2000) {
    for (const k of memoryWindows.keys()) {
      const suffix = Number(k.slice(k.lastIndexOf(':') + 1));
      if (suffix < windowId - 1) memoryWindows.delete(k);
    }
  }

  if (current > limit) {
    memoryWindows.set(fullKey, current - 1);
    return { allowed: false, retryAfterMs: Math.max(0, (windowId + 1) * windowMs - now) };
  }
  return { allowed: true, retryAfterMs: 0 };
}

async function consumeAuthLimit(key, limit, windowMs) {
  try {
    return await checkRateLimit({ key, limit, windowMs, count: 1, redisConfig: config.redis });
  } catch {
    return checkMemoryWindow(key, limit, windowMs);
  }
}

const ROUTE_LIMITS = {
  '/v1/auth/login': [
    { name: 'ip_email', limit: 10, windowMs: 5 * 60 * 1000, keyFn: (ip, req) => `auth:rl:login:${ip}:${String(req.body?.email || '').toLowerCase().trim()}` },
    { name: 'ip', limit: 25, windowMs: 5 * 60 * 1000, keyFn: (ip) => `auth:rl:login_ip:${ip}` },
    // Independent of IP: blocks distributed brute force targeting a single email from rotating IPs/proxies.
    {
      name: 'email',
      limit: 20,
      windowMs: 15 * 60 * 1000,
      keyFn: (_ip, req) => {
        const em = String(req.body?.email || '').toLowerCase().trim();
        return em ? `auth:rl:login_email:${em}` : null;
      },
    },
  ],
  '/v1/auth/mfa/verify-login': [
    { name: 'ip', limit: 10, windowMs: 5 * 60 * 1000, keyFn: (ip) => `auth:rl:mfa:${ip}` },
  ],
  '/v1/auth/register': [
    { name: 'ip', limit: 5, windowMs: 15 * 60 * 1000, keyFn: (ip) => `auth:rl:register:${ip}` },
  ],
  '/v1/auth/refresh': [
    { name: 'ip', limit: 30, windowMs: 5 * 60 * 1000, keyFn: (ip) => `auth:rl:refresh:${ip}` },
  ],
};

/**
 * Brute-force rate limiter middleware for authentication endpoints.
 */
export async function authRateLimit(req, res, next) {
  const rules = ROUTE_LIMITS[req.path];
  if (!rules) return next();

  const clientIp = extractClientIp(req) || 'unknown';
  for (const rule of rules) {
    const key = rule.keyFn(clientIp, req);
    if (!key) continue;
    const result = await consumeAuthLimit(key, rule.limit, rule.windowMs);
    if (!result.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      logger.warn({ path: req.path, clientIp, rule: rule.name }, 'Auth brute-force rate limit exceeded');
      return res.status(429).json({
        success: false,
        error: {
          code: 'AUTH_RATE_LIMITED',
          message: `Terlalu banyak percobaan. Silakan coba lagi dalam ${retryAfterSec} detik.`,
        },
      });
    }
  }
  return next();
}
