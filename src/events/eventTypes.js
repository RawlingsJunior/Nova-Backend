/**
 * Standardized Domain Event Types for Nova Eye Care Backend
 */
const EventTypes = Object.freeze({
  // Appointments
  APPOINTMENT_BOOKED: 'appointment.booked',
  APPOINTMENT_STATUS_UPDATED: 'appointment.status_updated',
  APPOINTMENT_CANCELLED: 'appointment.cancelled',
  APPOINTMENT_DELETED: 'appointment.deleted',

  // Authentication & Users
  USER_REGISTERED: 'user.registered',
  USER_LOGIN_SUCCESS: 'user.login_success',
  USER_LOGIN_FAILED: 'user.login_failed',
  USER_LOCKED: 'user.locked',
  USER_PASSWORD_UPDATED: 'user.password_updated',

  // Reviews
  REVIEW_SUBMITTED: 'review.submitted',
  REVIEW_APPROVED: 'review.approved',

  // Clinical & Billing
  SCREENING_RECORDED: 'screening.recorded',
  PRESCRIPTION_CREATED: 'prescription.created',
  INVOICE_CREATED: 'invoice.created'
});

module.exports = EventTypes;
