import { Redis } from 'ioredis';
import { buildRedisConnection } from './redis.js';

// In-memory fallback map<jti, expiresAtMs> so revocation works even if Redis is briefly unreachable or in unit tests.
const memoryBlacklist = new Map();
let redisClient = null;

function getBlacklistRedis() {
  if (!redisClient) {
    try {
      redisClient = new Redis({
        ...buildRedisConnection(),
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      redisClient.on('error', () => {
        // Silently degrade to in-memory fallback when Redis is unavailable.
      });
    } catch {
      return null;
    }
  }
  return redisClient;
}

export async function closeTokenBlacklistRedis() {
  if (redisClient) {
    try {
      redisClient.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    redisClient = null;
  }
}

function pruneExpiredMemory() {
  const now = Date.now();
  for (const [jti, expiresAt] of memoryBlacklist.entries()) {
    if (expiresAt <= now) memoryBlacklist.delete(jti);
  }
}

/**
 * Revokes a JWT by its `jti` until `expSeconds` (Unix seconds).
 * @param {string} jti
 * @param {number} [expSeconds]
 * @returns {Promise<void>}
 */
export async function blacklistToken(jti, expSeconds) {
  if (!jti) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = expSeconds ? Math.max(1, expSeconds - nowSec) : 3600;
  memoryBlacklist.set(jti, Date.now() + ttlSec * 1000);
  pruneExpiredMemory();

  const redis = getBlacklistRedis();
  if (!redis) return;
  try {
    if (redis.status === 'wait') await redis.connect();
    await redis.set(`jwt:revoked:${jti}`, '1', 'EX', ttlSec);
  } catch {
    // In-memory blacklist already recorded for this instance.
  }
}

/**
 * Checks whether a JWT `jti` has been revoked.
 * @param {string} jti
 * @returns {Promise<boolean>}
 */
export async function isTokenBlacklisted(jti) {
  if (!jti) return false;
  const expMs = memoryBlacklist.get(jti);
  if (expMs) {
    if (expMs > Date.now()) return true;
    memoryBlacklist.delete(jti);
  }

  const redis = getBlacklistRedis();
  if (!redis) return false;
  try {
    if (redis.status === 'wait') await redis.connect();
    const val = await redis.get(`jwt:revoked:${jti}`);
    return val === '1';
  } catch {
    return false;
  }
}
