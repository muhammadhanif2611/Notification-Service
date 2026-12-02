import net from 'node:net';

/**
 * Normalizes an IP address string (trims, strips IPv4-mapped `::ffff:`, strips IPv4 port).
 * @param {string} rawIp
 * @returns {string}
 */
export function normalizeIp(rawIp) {
  let ip = String(rawIp || '').trim();
  if (!ip) return '';

  // Strip brackets around IPv6 literal with optional port: [::1]:1234 -> ::1
  if (ip.startsWith('[')) {
    const endBracket = ip.indexOf(']');
    if (endBracket !== -1) ip = ip.slice(1, endBracket);
  } else if (net.isIPv4(ip.split(':')[0]) && ip.includes(':')) {
    ip = ip.split(':')[0];
  }

  // Strip zone ID (e.g. fe80::1%eth0)
  ip = ip.split('%')[0].toLowerCase();

  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (net.isIPv4(tail)) return tail;
  }

  return ip;
}

/**
 * Extracts client IP from Express request (honoring X-Forwarded-For left-most entry).
 * @param {import('express').Request} req
 * @returns {string}
 */
export function extractClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    const normalized = normalizeIp(first);
    if (normalized) return normalized;
  }
  return normalizeIp(req.ip || req.socket?.remoteAddress || '');
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function ipv6ToBigInt(ip) {
  const normalized = normalizeIp(ip);
  if (!net.isIPv6(normalized)) return null;
  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  // Handle embedded IPv4 tail if present
  const expandHextets = (arr) => {
    const out = [];
    for (const part of arr) {
      if (part.includes('.')) {
        const v4 = ipv4ToInt(part);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };

  const leftNums = expandHextets(left);
  const rightNums = expandHextets(right);
  if (!leftNums || !rightNums) return null;

  const missing = 8 - (leftNums.length + rightNums.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [...leftNums, ...Array(Math.max(0, missing)).fill(0), ...rightNums];
  let result = 0n;
  for (const h of full) {
    result = (result << 16n) | BigInt(h & 0xffff);
  }
  return result;
}

/**
 * Validates whether a string is a valid IPv4, IPv6, or CIDR entry.
 * @param {string} entry
 * @returns {boolean}
 */
export function isValidIpOrCidr(entry) {
  const raw = String(entry || '').trim();
  if (!raw) return false;
  const slashIdx = raw.indexOf('/');
  if (slashIdx === -1) {
    return net.isIP(normalizeIp(raw)) !== 0;
  }

  const base = normalizeIp(raw.slice(0, slashIdx));
  const prefixStr = raw.slice(slashIdx + 1);
  if (!/^\d+$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);

  if (net.isIPv4(base)) return prefix >= 0 && prefix <= 32;
  if (net.isIPv6(base)) return prefix >= 0 && prefix <= 128;
  return false;
}

function matchCidr(clientIp, cidrEntry) {
  const [rawBase, prefixStr] = cidrEntry.split('/');
  const base = normalizeIp(rawBase);
  const prefix = Number(prefixStr);

  if (net.isIPv4(clientIp) && net.isIPv4(base)) {
    const clientInt = ipv4ToInt(clientIp);
    const baseInt = ipv4ToInt(base);
    if (clientInt === null || baseInt === null) return false;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (clientInt & mask) === (baseInt & mask);
  }

  if (net.isIPv6(clientIp) && net.isIPv6(base)) {
    const clientBig = ipv6ToBigInt(clientIp);
    const baseBig = ipv6ToBigInt(base);
    if (clientBig === null || baseBig === null) return false;
    if (prefix === 0) return true;
    const shift = BigInt(128 - prefix);
    return (clientBig >> shift) === (baseBig >> shift);
  }

  return false;
}

/**
 * Checks whether `clientIp` is permitted by `allowedIps`.
 * Empty or missing `allowedIps` allows all IPs (backward-compatible default).
 * @param {string} clientIp
 * @param {string[]|null|undefined} allowedIps
 * @returns {boolean}
 */
export function isIpAllowed(clientIp, allowedIps) {
  if (!Array.isArray(allowedIps) || allowedIps.length === 0) return true;
  const normalizedClient = normalizeIp(clientIp);
  if (!normalizedClient) return false;

  for (const rawEntry of allowedIps) {
    const entry = String(rawEntry || '').trim();
    if (!entry) continue;
    if (entry.includes('/')) {
      if (matchCidr(normalizedClient, entry)) return true;
    } else if (normalizeIp(entry) === normalizedClient) {
      return true;
    }
  }
  return false;
}
