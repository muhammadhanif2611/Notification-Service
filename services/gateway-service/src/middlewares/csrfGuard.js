const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isOriginAllowed(origin, corsOrigins, environment) {
  if (!origin) return false;
  if (corsOrigins.includes('*') || corsOrigins.includes(origin)) return true;
  if (environment === 'development') {
    try {
      const url = new URL(origin);
      if (['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * CSRF protection middleware for cookie-authenticated state-changing requests.
 * Non-browser API requests (x-api-key or Authorization Bearer) and safe GET/HEAD/OPTIONS are skipped.
 * @param {{ corsOrigins: string[], environment: string }} config
 */
export function createCsrfGuard({ corsOrigins = [], environment = 'production' } = {}) {
  return (req, res, next) => {
    if (!STATE_CHANGING_METHODS.has(req.method)) return next();
    if (req.headers['x-api-key'] || req.headers.authorization) return next();
    if (!req.headers.cookie) return next();

    const originHeader = req.headers.origin;
    if (originHeader) {
      if (isOriginAllowed(originHeader.replace(/\/+$/, ''), corsOrigins, environment)) {
        return next();
      }
      return res.status(403).json({
        success: false,
        error: { code: 'CSRF_ORIGIN_DENIED', message: 'Cross-site request blocked by CSRF origin check.' },
      });
    }

    const refererHeader = req.headers.referer;
    if (refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin;
        if (isOriginAllowed(refOrigin, corsOrigins, environment)) {
          return next();
        }
      } catch {
        // Malformed referer rejected below.
      }
    }

    return res.status(403).json({
      success: false,
      error: { code: 'CSRF_ORIGIN_DENIED', message: 'Cross-site request blocked by CSRF origin check.' },
    });
  };
}
