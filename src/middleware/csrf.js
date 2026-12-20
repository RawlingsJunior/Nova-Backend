const { parseCookies, SESSION_COOKIE, CSRF_COOKIE } = require('../lib/session');

/**
 * SEC-02 — CSRF protection for cookie-authenticated, state-changing requests.
 *
 * Only requests that rely on the ambient session cookie are exposed to CSRF, so a
 * Bearer-authenticated request (no cookie) is skipped. Protection combines:
 *   1. Origin/Referer allowlisting (when ALLOWED_ORIGINS is configured), and
 *   2. a double-submit token: the `nova_csrf` cookie value must be echoed back in
 *      the `X-CSRF-Token` header.
 */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Endpoints that establish or verify credentials *before* a session exists.
 * CSRF protection exists to stop a third party from acting through an existing,
 * ambient session; it must not guard the sign-in entry points themselves.
 * Otherwise a stale/expired `nova_session` cookie is enough to lock the user out
 * of signing in (silent 403 CSRF_TOKEN).
 */
const PRE_AUTH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/google',
  '/api/auth/mfa/verify',
  '/api/auth/send-otp',
  '/api/auth/send-reset-otp',
  '/api/auth/verify-reset-otp'
]);

const getAllowedOrigins = () =>
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const csrfProtection = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }

  // Sign-in / credential-establishment endpoints are not protected by an ambient
  // session, so CSRF must not block them (see PRE_AUTH_PATHS above).
  if (PRE_AUTH_PATHS.has(req.path)) {
    return next();
  }

  const cookies = parseCookies(req);
  const hasSessionCookie = Boolean(cookies[SESSION_COOKIE]);
  const hasAuthHeader = Boolean(req.header('Authorization'));

  // Bearer requests are not dependent on ambient credentials → not CSRF-susceptible.
  if (!hasSessionCookie || hasAuthHeader) {
    return next();
  }

  const allowedOrigins = getAllowedOrigins();
  const originHeader = req.header('Origin') || req.header('Referer');

  if (allowedOrigins.length > 0) {
    if (!originHeader) {
      return res.status(403).json({
        error: 'CSRF_ORIGIN',
        message: 'Request origin could not be verified.'
      });
    }
    let originHost;
    try {
      originHost = new URL(originHeader).origin;
    } catch {
      return res.status(403).json({
        error: 'CSRF_ORIGIN',
        message: 'Invalid request origin.'
      });
    }
    if (!allowedOrigins.includes(originHost)) {
      return res.status(403).json({
        error: 'CSRF_ORIGIN',
        message: 'Request origin is not allowed.'
      });
    }
  }

  const headerToken = req.header('X-CSRF-Token');
  const cookieToken = cookies[CSRF_COOKIE];
  if (!cookieToken || !headerToken || headerToken !== cookieToken) {
    return res.status(403).json({
      error: 'CSRF_TOKEN',
      message: 'Invalid or missing CSRF token. Please refresh the page and try again.'
    });
  }

  return next();
};

module.exports = { csrfProtection };
