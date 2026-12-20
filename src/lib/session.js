const crypto = require('crypto');

/**
 * SEC-02 — server-managed session credentials.
 *
 * The session JWT is delivered in an HttpOnly cookie so it is never readable by
 * JavaScript. A companion, deliberately JS-readable CSRF cookie carries a random
 * double-submit token (not a secret) that the SPA echoes back in a header.
 *
 * Cookie attributes are configurable for the deployment topology:
 *   COOKIE_SAMESITE  'lax' (default, same-site) | 'none' (cross-site, needs HTTPS)
 *   COOKIE_DOMAIN    e.g. '.novaeyecareservice.com'
 *   COOKIE_SECURE    'true' forces Secure in non-production
 */

const SESSION_COOKIE = 'nova_session';
const CSRF_COOKIE = 'nova_csrf';
const RESET_COOKIE = 'nova_reset';
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 1 day — matches the JWT expiry
const RESET_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes — matches the reset authorization

const isSecure = () =>
  process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';

const sameSitePolicy = () => (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();

const baseCookieOptions = (res) => {
  // Render cannot set a cookie for the clinic domain. Keep all auth cookies
  // host-only and partitioned by the browser's top-level site on Render.
  const hostname = res.req?.hostname || process.env.RENDER_EXTERNAL_HOSTNAME || '';
  if (hostname.toLowerCase().endsWith('.onrender.com')) {
    return { httpOnly: true, secure: true, sameSite: 'none', partitioned: true, path: '/' };
  }
  /** @type {Record<string, unknown>} */
  const opts = {
    httpOnly: true,
    secure: isSecure(),
    sameSite: sameSitePolicy(),
    path: '/'
  };
  if (process.env.COOKIE_DOMAIN) opts.domain = process.env.COOKIE_DOMAIN;
  return opts;
};

const setSessionCookie = (res, token) => {
  res.cookie(SESSION_COOKIE, token, { ...baseCookieOptions(res), maxAge: SESSION_MAX_AGE_MS });
  // Double-submit CSRF token — readable by the SPA on purpose, it is not a secret.
  const csrf = crypto.randomBytes(24).toString('hex');
  res.set('X-CSRF-Token', csrf);
  res.set('Cache-Control', 'private, no-store');
  res.cookie(CSRF_COOKIE, csrf, {
    ...baseCookieOptions(res),
    httpOnly: false,
    maxAge: SESSION_MAX_AGE_MS
  });
};

const clearSessionCookie = (res) => {
  res.clearCookie(SESSION_COOKIE, baseCookieOptions(res));
  res.clearCookie(CSRF_COOKIE, { ...baseCookieOptions(res), httpOnly: false });
};

/**
 * SEC-01 — the single-use password-reset authorization is held in an HttpOnly cookie
 * so it never touches JavaScript or browser storage. It is path-scoped to the auth
 * API and cleared as soon as it is used or rejected.
 */
const setResetCookie = (res, token) => {
  res.cookie(RESET_COOKIE, token, {
    ...baseCookieOptions(res),
    maxAge: RESET_MAX_AGE_MS,
    path: '/api/auth'
  });
};

const clearResetCookie = (res) => {
  res.clearCookie(RESET_COOKIE, { ...baseCookieOptions(res), path: '/api/auth' });
};

/** Minimal cookie header parser so we do not depend on an extra package. */
const parseCookies = (req) => {
  const header = req.headers && req.headers.cookie;
  /** @type {Record<string, string>} */
  const out = {};
  if (!header) return out;
  header.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    if (!key) return;
    try {
      out[key] = decodeURIComponent(pair.slice(idx + 1).trim());
    } catch {
      out[key] = pair.slice(idx + 1).trim();
    }
  });
  return out;
};

// --- Server-side revocation (logout + password change) -------------------------
/** @type {Map<string, number>} jti -> expiry (epoch ms) */
const revokedJtis = new Map();
/** @type {Map<string, number>} userId -> epoch seconds; sessions issued before this are invalid */
const userInvalidBefore = new Map();

const revokeJti = (jti, expiresAtMs) => {
  if (!jti) return;
  revokedJtis.set(jti, expiresAtMs || Date.now() + SESSION_MAX_AGE_MS);
};

const isJtiRevoked = (jti) => {
  if (!jti) return false;
  const exp = revokedJtis.get(jti);
  if (!exp) return false;
  if (exp <= Date.now()) {
    revokedJtis.delete(jti);
    return false;
  }
  return true;
};

/** Invalidate every existing session for a user (used after a password change/reset). */
const invalidateUserSessions = (userId) => {
  if (!userId) return;
  userInvalidBefore.set(String(userId), Math.floor(Date.now() / 1000));
};

const isSessionValid = (decoded) => {
  if (!decoded) return false;
  if (isJtiRevoked(decoded.jti)) return false;
  const invalidBefore = userInvalidBefore.get(String(decoded.id));
  if (invalidBefore && (decoded.iat || 0) < invalidBefore) return false;
  return true;
};

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [jti, exp] of revokedJtis) {
    if (exp <= now) revokedJtis.delete(jti);
  }
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

module.exports = {
  SESSION_COOKIE,
  CSRF_COOKIE,
  RESET_COOKIE,
  SESSION_MAX_AGE_MS,
  RESET_MAX_AGE_MS,
  setSessionCookie,
  clearSessionCookie,
  setResetCookie,
  clearResetCookie,
  parseCookies,
  revokeJti,
  isJtiRevoked,
  invalidateUserSessions,
  isSessionValid
};
