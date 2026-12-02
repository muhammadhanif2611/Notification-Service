import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'gateway-service',
  'auth-service',
  'client-service',
  'notification-service',
  'dispatch-service',
  'callback-log-service',
  'redis',
  'frontend',
  'postgres',
  'postgrest',
]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.arpa', '.lan', '.home'];

function parseIpv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inIpv4Cidr(ipInt, baseIp, prefix) {
  const baseInt = parseIpv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const RESERVED_IPV4_CIDRS = [
  ['0.0.0.0', 8],          // Current network
  ['10.0.0.0', 8],         // Private RFC1918
  ['100.64.0.0', 10],      // Carrier-grade NAT RFC6598
  ['127.0.0.0', 8],        // Loopback
  ['169.254.0.0', 16],     // Link-local & cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],      // Private RFC1918
  ['192.0.0.0', 24],       // IETF protocol assignments
  ['192.0.2.0', 24],       // TEST-NET-1
  ['192.168.0.0', 16],     // Private RFC1918
  ['198.18.0.0', 15],      // Benchmarking
  ['198.51.100.0', 24],    // TEST-NET-2
  ['203.0.113.0', 24],     // TEST-NET-3
  ['224.0.0.0', 4],        // Multicast
  ['240.0.0.0', 4],        // Reserved / broadcast
];

function stripZoneAndBrackets(ip) {
  return String(ip || '').trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
}

function extractMappedIpv4(ipv6) {
  if (!ipv6.startsWith('::ffff:')) return null;
  const tail = ipv6.slice('::ffff:'.length);
  if (net.isIPv4(tail)) return tail;
  const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!hexMatch) return null;
  const hi = parseInt(hexMatch[1], 16);
  const lo = parseInt(hexMatch[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Checks if an IPv4 or IPv6 address belongs to private, loopback, link-local, or reserved space.
 * @param {string} rawIp
 * @returns {boolean}
 */
export function isPrivateOrReservedIp(rawIp) {
  const ip = stripZoneAndBrackets(rawIp);
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    const ipInt = parseIpv4ToInt(ip);
    if (ipInt === null) return true;
    return RESERVED_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(ipInt, base, prefix));
  }

  if (net.isIPv6(ip)) {
    const mappedIpv4 = extractMappedIpv4(ip);
    if (mappedIpv4) return isPrivateOrReservedIp(mappedIpv4);

    if (ip === '::' || ip === '::1') return true;
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

function createSsrfError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.errorCode = 'SSRF_BLOCKED';
  err.code = 'SSRF_BLOCKED';
  return err;
}

/**
 * Validates a webhook URL against SSRF rules (protocol, hostname, embedded credentials, DNS resolution).
 * @param {string} rawUrl
 * @param {object} [options]
 * @param {boolean} [options.allowHttpInDev]
 * @param {Function} [options.lookupFn]
 * @returns {Promise<URL>}
 */
export async function validateWebhookUrl(
  rawUrl,
  {
    allowHttpInDev = process.env.NODE_ENV !== 'production',
    lookupFn = dns.lookup,
  } = {}
) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw createSsrfError('Webhook URL is invalid.');
  }

  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw createSsrfError('Webhook URL must use HTTPS (or HTTP in development).');
  }
  if (parsed.protocol === 'http:' && !allowHttpInDev) {
    throw createSsrfError('Webhook URL must use HTTPS in production.');
  }
  if (parsed.username || parsed.password) {
    throw createSsrfError('Webhook URL must not contain embedded credentials.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname) {
    throw createSsrfError('Webhook URL hostname is invalid.');
  }
  if (BLOCKED_HOSTNAMES.has(hostname) || BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))) {
    throw createSsrfError(`Webhook target hostname '${hostname}' is blocked for security reasons.`);
  }

  const literal = stripZoneAndBrackets(hostname);
  if (net.isIP(literal)) {
    if (isPrivateOrReservedIp(literal)) {
      throw createSsrfError(`Webhook target IP '${literal}' is in a private or reserved network.`);
    }
    return parsed;
  }

  let resolved;
  try {
    resolved = await lookupFn(hostname, { all: true });
  } catch {
    throw createSsrfError(`Could not resolve webhook hostname '${hostname}'.`);
  }

  const addresses = Array.isArray(resolved) ? resolved : [resolved];
  if (addresses.length === 0) {
    throw createSsrfError(`Webhook hostname '${hostname}' did not resolve to any IP address.`);
  }
  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw createSsrfError(`Webhook hostname '${hostname}' resolves to a private or reserved IP.`);
    }
  }

  return parsed;
}
