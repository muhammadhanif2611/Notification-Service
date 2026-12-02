import {
  verifyApiKey,
  verifyAuthToken,
  extractKeyPreview,
  extractClientIp,
  isIpAllowed,
  isTokenBlacklisted,
  parseCookies,
  createLogger,
} from '@notification-gateway/shared';
import * as apiKeyRepository from '../repositories/apiKeyRepository.js';
import * as profileRepository from '../repositories/profileRepository.js';

const logger = createLogger('gateway-service');

// Middleware autentikasi API Key (+ IP Whitelisting), JWT Bearer/Cookie (+ Blacklist), dan pemeriksaan role.
export async function apiKeyAuth(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({ success: false, error: { code: 'MISSING_API_KEY', message: 'Header x-api-key is required.' } });
  }

  try {
    const keyPrefix = apiKey.startsWith('ngw_prod_') ? 'ngw_prod_' : apiKey.startsWith('ngw_sand_') ? 'ngw_sand_' : null;
    if (!keyPrefix) {
      return res.status(401).json({ success: false, error: { code: 'INVALID_API_KEY_FORMAT', message: 'API Key must start with ngw_prod_ or ngw_sand_' } });
    }

    const keys = await apiKeyRepository.findActiveByPrefixAndPreview(keyPrefix, extractKeyPreview(apiKey));
    if (!keys?.length) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or inactive API Key.' } });
    }

    let matchedKey = null;
    for (const keyRecord of keys) {
      if (keyRecord.key_hash && await verifyApiKey(apiKey, keyRecord.key_hash)) {
        matchedKey = keyRecord;
        break;
      }
    }

    if (!matchedKey) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or inactive API Key.' } });
    }

    if (matchedKey.expires_at && new Date(matchedKey.expires_at).getTime() <= Date.now()) {
      return res.status(401).json({
        success: false,
        error: { code: 'API_KEY_EXPIRED', message: 'API Key has expired. Please rotate or generate a new key.' },
      });
    }

    if (!matchedKey?.projects?.is_active) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API Key or associated project is inactive.' } });
    }

    if (matchedKey.projects.owner_id && matchedKey.projects.profiles?.is_active !== true) {
      return res.status(401).json({ success: false, error: { code: 'ACCOUNT_INACTIVE', message: 'Client account is inactive.' } });
    }

    const clientIp = extractClientIp(req);
    if (!isIpAllowed(clientIp, matchedKey.allowed_ips)) {
      logger.warn({ keyId: matchedKey.id, clientIp }, 'API Key request rejected by IP whitelist');
      return res.status(403).json({
        success: false,
        error: { code: 'IP_NOT_ALLOWED', message: 'Request IP address is not whitelisted for this API Key.' },
      });
    }

    req.project = matchedKey.projects;
    req.apiKeyRecord = matchedKey;
    req.environment = matchedKey.environment;

    await apiKeyRepository.updateLastUsed(matchedKey.id).catch(() => { });

    next();
  } catch (err) {
    logger.error({ err: err.message }, 'API Key authentication failed');
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to authenticate API key.' } });
  }
}

function extractAccessToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.split(' ')[1];
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies.ngw_access_token || null;
}

export async function jwtAuth(req, res, next) {
  const rawToken = extractAccessToken(req);
  if (!rawToken) {
    return res.status(401).json({ success: false, error: { code: 'MISSING_TOKEN', message: 'Authorization Bearer token is required.' } });
  }

  const decoded = verifyAuthToken(rawToken);
  if (!decoded) {
    return res.status(401).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Token is invalid or expired.' } });
  }

  if (decoded.jti && await isTokenBlacklisted(decoded.jti)) {
    return res.status(401).json({ success: false, error: { code: 'TOKEN_REVOKED', message: 'Session has been revoked. Please log in again.' } });
  }

  try {
    const profile = await profileRepository.findAccessById(decoded.userId);
    if (!profile?.is_active) {
      return res.status(401).json({ success: false, error: { code: 'ACCOUNT_INACTIVE', message: 'Account is inactive or no longer exists.' } });
    }
    req.user = { ...decoded, role: profile.role };
    next();
  } catch (error) {
    logger.error({ err: error.message }, 'User authentication lookup failed');
    return res.status(503).json({ success: false, error: { code: 'AUTH_UNAVAILABLE', message: 'Authentication is temporarily unavailable.' } });
  }
}

export function roleCheck(allowedRoles = ['admin']) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Access forbidden: Insufficient permissions.' } });
    }
    next();
  };
}
