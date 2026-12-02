import { createLogger, getInternalAuthHeaders, extractClientIp } from '@notification-gateway/shared';

const logger = createLogger('gateway-service:proxy');
const PROXY_TIMEOUT_MS = 20000;

// Meneruskan request HTTP dari Gateway ke microservice tujuan beserta internal secret, konteks user, project, API key, dan cookies.
export async function forwardProxyRequest(targetUrl, req, res) {
  try {
    let url = targetUrl;
    if (req.method === 'GET' || req.method === 'HEAD') {
      const queryString = new URLSearchParams(req.query).toString();
      if (queryString) url += `?${queryString}`;
    }

    const clientIp = extractClientIp(req);
    const headers = {
      'Content-Type': 'application/json',
      ...getInternalAuthHeaders(),
      ...(clientIp ? { 'x-forwarded-for': clientIp } : {}),
      ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
      ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] } : {}),
      ...(req.headers['idempotency-key'] ? { 'idempotency-key': req.headers['idempotency-key'] } : {}),
      ...(req.user ? { 'x-user-id': req.user.userId, 'x-user-role': req.user.role } : {}),
      ...(req.user?.jti ? { 'x-token-jti': String(req.user.jti) } : {}),
      ...(req.user?.exp ? { 'x-token-exp': String(req.user.exp) } : {}),
      ...(req.project ? { 'x-project-id': req.project.id } : {}),
      ...(req.environment ? { 'x-environment': req.environment } : {}),
      ...(req.apiKeyRecord?.key_prefix ? { 'x-api-key-prefix': req.apiKeyRecord.key_prefix } : {}),
      ...(Array.isArray(req.apiKeyRecord?.scopes) ? { 'x-api-key-scopes': JSON.stringify(req.apiKeyRecord.scopes) } : {})
    };

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const body = hasBody && req.body ? JSON.stringify(req.body) : undefined;

    const response = await fetch(url, {
      method: req.method,
      headers,
      ...(hasBody ? { body } : {}),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS)
    });

    const setCookies = response.headers.getSetCookie?.() || [];
    if (setCookies.length > 0) {
      res.setHeader('Set-Cookie', setCookies);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await response.json();
      return res.status(response.status).json(data);
    }

    const text = await response.text();
    return res.status(response.status).send(text);
  } catch (err) {
    if (err.name === 'TimeoutError') {
      logger.error({ targetUrl, method: req.method }, 'Proxy request timed out after 20s');
      return res.status(504).json({
        success: false,
        error: { code: 'GATEWAY_TIMEOUT', message: 'Target microservice request timed out' }
      });
    }

    logger.error({ targetUrl, err: err.message }, 'Proxy request failed');
    return res.status(502).json({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Target microservice unavailable or unreachable' }
    });
  }
}
