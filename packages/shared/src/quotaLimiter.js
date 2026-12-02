import { Redis } from 'ioredis';
import { buildRedisConnection } from './redis.js';

const memoryQuotaMap = new Map();
const memorySeedPromises = new Map();
let redisClient = null;

const RESERVE_QUOTA_LUA = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
local requested = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
if (cur + requested) > limit then
  return {0, cur}
end
local nextVal = redis.call('INCRBY', KEYS[1], requested)
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ttl)
end
return {1, nextVal}
`;

const RELEASE_QUOTA_LUA = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
local delta = tonumber(ARGV[1])
local nextVal = cur - delta
if nextVal < 0 then nextVal = 0 end
redis.call('SET', KEYS[1], tostring(nextVal), 'KEEPTTL')
return nextVal
`;

function getQuotaRedis() {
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
        // Degrade silently to per-process atomic memory fallback when Redis is unavailable.
      });
    } catch {
      return null;
    }
  }
  return redisClient;
}

function getQuotaKey(projectId) {
  const utcDay = new Date().toISOString().slice(0, 10);
  return `quota:daily:${projectId}:${utcDay}`;
}

function getSecondsUntilUtcMidnightPlusBuffer() {
  const now = new Date();
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 60);
  return Math.max(120, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

async function ensureMemorySeeded(key, getDbTodayCount, ttlSec) {
  const existing = memoryQuotaMap.get(key);
  if (existing && existing.expiresAt > Date.now()) {
    return existing;
  }

  let seedPromise = memorySeedPromises.get(key);
  if (!seedPromise) {
    seedPromise = (async () => {
      const dbCount = typeof getDbTodayCount === 'function' ? Number(await getDbTodayCount()) || 0 : 0;
      const entry = { count: dbCount, expiresAt: Date.now() + ttlSec * 1000 };
      memoryQuotaMap.set(key, entry);
      return entry;
    })().finally(() => {
      memorySeedPromises.delete(key);
    });
    memorySeedPromises.set(key, seedPromise);
  }
  return seedPromise;
}

/**
 * Secara atomik memeriksa dan mereservasi kuota harian project (mencegah TOCTOU race condition
 * ketika beberapa request masuk secara bersamaan). Memakai Redis Lua script dan fallback atomik in-memory.
 * @param {{ projectId: string, dailyQuota: number, count?: number, getDbTodayCount?: () => Promise<number> }} params
 * @returns {Promise<{ allowed: boolean, currentCount: number, remaining: number }>}
 */
export async function reserveDailyQuota({ projectId, dailyQuota, count = 1, getDbTodayCount } = {}) {
  const requested = Math.max(1, Number(count) || 1);
  const limit = Number(dailyQuota) || 0;
  if (!projectId || limit <= 0) {
    return { allowed: false, currentCount: 0, remaining: 0 };
  }

  const key = getQuotaKey(projectId);
  const ttlSec = getSecondsUntilUtcMidnightPlusBuffer();
  const redis = getQuotaRedis();

  if (redis) {
    try {
      if (redis.status === 'wait') await redis.connect();
      const exists = await redis.exists(key);
      if (!exists && typeof getDbTodayCount === 'function') {
        const dbCount = Number(await getDbTodayCount()) || 0;
        await redis.set(key, String(dbCount), 'EX', ttlSec, 'NX');
      }
      const res = await redis.eval(RESERVE_QUOTA_LUA, 1, key, requested, limit, ttlSec);
      const allowed = Number(res?.[0]) === 1;
      const currentCount = Number(res?.[1]) || 0;
      return {
        allowed,
        currentCount,
        remaining: Math.max(0, limit - currentCount),
      };
    } catch {
      // Fall back to atomic in-memory reservation below.
    }
  }

  const entry = await ensureMemorySeeded(key, getDbTodayCount, ttlSec);
  if (entry.count + requested > limit) {
    return {
      allowed: false,
      currentCount: entry.count,
      remaining: Math.max(0, limit - entry.count),
    };
  }
  entry.count += requested;
  return {
    allowed: true,
    currentCount: entry.count,
    remaining: Math.max(0, limit - entry.count),
  };
}

/**
 * Mengembalikan reservasi kuota harian apabila request ditolak oleh rate-limit atau antrean gagal.
 * @param {{ projectId: string, count?: number }} params
 */
export async function releaseDailyQuota({ projectId, count = 1 } = {}) {
  const delta = Math.max(1, Number(count) || 1);
  if (!projectId) return;
  const key = getQuotaKey(projectId);

  const entry = memoryQuotaMap.get(key);
  if (entry) {
    entry.count = Math.max(0, entry.count - delta);
  }

  const redis = getQuotaRedis();
  if (redis) {
    try {
      if (redis.status === 'wait') await redis.connect();
      await redis.eval(RELEASE_QUOTA_LUA, 1, key, delta);
    } catch {
      // Ignore Redis release failure when offline.
    }
  }
}

export function resetMemoryQuotaForTesting() {
  memoryQuotaMap.clear();
  memorySeedPromises.clear();
}

export async function closeQuotaLimiterRedis() {
  if (redisClient) {
    try {
      redisClient.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    redisClient = null;
  }
}
