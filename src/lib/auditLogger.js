const db = require('../config/db');
const logger = require('./logger');

/**
 * Record a security or system event in the audit_logs table
 * Non-blocking: logs errors without crashing the main request flow
 * 
 * @param {Object} [params]
 * @param {string} [params.userId] - UUID of the user associated with action
 * @param {string} [params.action] - Event action code (e.g., 'LOGIN_SUCCESS', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'ROLE_CHANGED')
 * @param {Object|string} [params.details] - Metadata or context for the event
 * @param {string} [params.ip] - IP address of the requester
 * @param {string} [params.requestId] - Request correlation ID
 * @param {any} [params.req] - Express request to extract IP / user / requestId from if omitted
 */
const logAuditEvent = async ({ userId, action = 'SYSTEM_EVENT', details = {}, ip, requestId, req } = {}) => {
  try {
    let clientIp = ip;
    let userAgent;
    let reqId = requestId;

    if (req) {
      if (!clientIp) {
        const forwarded = req.headers ? req.headers['x-forwarded-for'] : undefined;
        const rawXForwarded = Array.isArray(forwarded) ? forwarded[0] : (typeof forwarded === 'string' ? forwarded : undefined);
        clientIp = (req.headers && req.headers['cf-connecting-ip']) || (rawXForwarded ? rawXForwarded.split(',')[0].trim() : undefined) || req.ip;
      }
      userAgent = req.headers ? req.headers['user-agent'] : undefined;
      reqId = reqId || req.id || (req.headers ? req.headers['x-request-id'] : undefined);
    }
    const finalIp = clientIp || 'unknown';
    const finalRequestId = reqId || null;
    const uId = userId || (req && req.user ? req.user.id : null);
    
    // Sanitize and mask sensitive values
    let detailsObj = typeof details === 'object' && details !== null ? { ...details } : { message: String(details) };
    detailsObj = logger.sanitize(detailsObj);

    if (userAgent && !detailsObj.userAgent) {
      detailsObj.userAgent = userAgent.substring(0, 150);
    }
    const detailsJson = JSON.stringify(detailsObj);

    await db.query(
      `INSERT INTO audit_logs (user_id, action, details, ip, request_id) VALUES ($1, $2, $3, $4, $5)`,
      [uId, action, detailsJson, finalIp, finalRequestId]
    );

    // Mirror to structured logger audit stream
    logger.audit(action, {
      userId: uId,
      ip: finalIp,
      requestId: finalRequestId,
      ...detailsObj
    });
  } catch (err) {
    logger.error('Failed to record audit log:', { error: err.message, action });
  }
};

module.exports = { logAuditEvent };
