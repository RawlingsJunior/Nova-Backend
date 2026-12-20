const db = require('../config/db');
const jwt = require('jsonwebtoken');
const logger = require('../lib/logger');
const { parseCookies, SESSION_COOKIE, isSessionValid } = require('../lib/session');

/**
 * Resolve the session credential from the HttpOnly cookie (preferred) or, during the
 * documented migration window, from a Bearer Authorization header.
 */
const extractToken = (req) => {
  const authHeader = req.header('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return { token: authHeader.slice(7), source: 'bearer' };
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE]) {
    return { token: cookies[SESSION_COOKIE], source: 'cookie' };
  }
  return { token: null, source: null };
};

const attachUser = (req, decoded) => {
  req.user = decoded;
  const userRole = (decoded.role || 'patient').toLowerCase();
  req.user.role = userRole;
  req.user.permissions = ROLE_PERMISSIONS[userRole] || ROLE_PERMISSIONS.patient;
};

const ROLE_PERMISSIONS = {
  super_admin: ['*'],
  admin: [
    'users:read', 'users:manage',
    'appointments:read', 'appointments:manage',
    'screenings:read', 'screenings:manage',
    'sms:read', 'sms:send', 'sms:broadcast', 'sms:manage',
    'cms:manage', 'settings:manage',
    'notifications:manage', 'analytics:read'
  ],
  optometrist: [
    'appointments:read', 'appointments:update',
    'screenings:read', 'screenings:manage',
    'medical_history:read', 'medical_history:update',
    'prescriptions:manage'
  ],
  doctor: [
    'appointments:read', 'appointments:update',
    'screenings:read', 'screenings:manage',
    'medical_history:read', 'medical_history:update',
    'prescriptions:manage'
  ],
  staff: [
    'appointments:read', 'appointments:create',
    'users:read', 'notifications:read'
  ],
  patient: [
    'self:read', 'self:update'
  ]
};

/**
 * Standard JWT Authentication Middleware
 */
const authMiddleware = async (req, res, next) => {
  const { token, source } = extractToken(req);

  if (!token) {
    return res.status(401).json({ 
      error: 'UNAUTHORIZED',
      message: 'Authentication token required.' 
    });
  }

  try {
    const decoded = /** @type {any} */ (jwt.verify(token, process.env.JWT_SECRET || 'secret'));

    // Reject revoked sessions (logout) and sessions invalidated by a password change.
    if (decoded.purpose || !isSessionValid(decoded)) {
      return res.status(401).json({
        error: 'SESSION_REVOKED',
        message: 'Your session is no longer valid. Please sign in again.'
      });
    }

    // A demotion must take effect even for an unexpired staff session.
    if (['admin', 'super_admin'].includes(decoded.role?.toLowerCase())) {
      try {
        const current = await db.query(
          'SELECT 1 FROM user_roles WHERE user_id = $1 AND role = $2',
          [decoded.id, decoded.role.toLowerCase()]
        );
        if (!current.rows.length) {
          return res.status(401).json({ message: 'Account permissions changed. Sign in again.' });
        }
      } catch {
        return res.status(503).json({ message: 'Unable to verify account permissions.' });
      }
    }

    attachUser(/** @type {any} */ (req), decoded);
    (/** @type {any} */ (req)).sessionSource = source;

    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ 
        error: 'TOKEN_EXPIRED',
        message: 'Your session has expired. Please sign in again.' 
      });
    }
    return res.status(401).json({ 
      error: 'INVALID_TOKEN',
      message: 'Invalid authorization token.' 
    });
  }
};

/**
 * Optional Authentication (continues as guest if token not provided)
 */
const optionalAuthMiddleware = (req, res, next) => {
  const { token, source } = extractToken(req);

  if (!token) {
    return next();
  }

  try {
    const decoded = /** @type {any} */ (jwt.verify(token, process.env.JWT_SECRET || 'secret'));
    if (!decoded.purpose && isSessionValid(decoded)) {
      attachUser(/** @type {any} */ (req), decoded);
      (/** @type {any} */ (req)).sessionSource = source;
    } else {
      (/** @type {any} */ (req)).user = null;
    }
  } catch (err) {
    // Proceed as unauthenticated guest
    (/** @type {any} */ (req)).user = null;
  }
  next();
};

/**
 * Check if the user has any of the specified roles
 */
const requireRole = (allowedRoles = []) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    }

    const hasRole = allowedRoles.some(r => r.toLowerCase() === req.user.role?.toLowerCase());
    if (hasRole) {
      return next();
    }

    logger.warn(`Forbidden role access attempt: user ${req.user.id} (${req.user.role}) -> ${req.originalUrl}`);
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'You do not have permission to access this resource.'
    });
  };
};

/**
 * Legacy Admin Middleware (Backwards compatible)
 */
const adminMiddleware = requireRole(['admin', 'super_admin']);

/**
 * Doctor / Optometrist Middleware
 */
const clinicalStaffMiddleware = requireRole(['admin', 'super_admin', 'optometrist', 'doctor']);

/**
 * Granular Permission Guard
 */
const requirePermission = (permission) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    }

    const perms = req.user.permissions || [];
    const hasPerm = perms.includes('*') || perms.includes(permission);

    if (hasPerm) {
      return next();
    }

    logger.warn(`Forbidden permission attempt: user ${req.user.id} lacks '${permission}'`);
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: `Required permission '${permission}' not granted.`
    });
  };
};

/**
 * Ownership / IDOR Protection: Patient can only access their own resource or Admin
 */
const requireSelfOrAdmin = (paramKey = 'userId') => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    }

    const targetId = req.params[paramKey] || req.query[paramKey] || req.body[paramKey];
    const isSelf = String(req.user.id) === String(targetId);
    const isAdmin = req.user.role === 'admin' || req.user.role === 'super_admin';

    if (isSelf || isAdmin) {
      return next();
    }

    logger.warn(`IDOR blocked: User ${req.user.id} attempted to access resource for ${targetId}`);
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'You can only access or modify your own records.'
    });
  };
};

/**
 * Super Admin Middleware ("Overall Boss" only)
 */
const superAdminMiddleware = requireRole(['super_admin']);

module.exports = {
  authMiddleware,
  optionalAuthMiddleware,
  requireRole,
  adminMiddleware,
  superAdminMiddleware,
  clinicalStaffMiddleware,
  requirePermission,
  requireSelfOrAdmin,
  ROLE_PERMISSIONS
};

