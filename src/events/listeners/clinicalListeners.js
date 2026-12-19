const db = require('../../config/db');
const { sendPushToUser } = require('../../services/fcmService');
const { notifyAdmins } = require('../../services/adminNotificationService');
const { logAuditEvent } = require('../../lib/auditLogger');
const logger = require('../../lib/logger');
const EventTypes = require('../eventTypes');

/**
 * Register Clinical, Billing & Review Domain Event Listeners
 * @param {import('../eventBus')} bus 
 */
function registerClinicalListeners(bus) {
  // 1. REVIEW_SUBMITTED
  bus.subscribe(EventTypes.REVIEW_SUBMITTED, async (payload) => {
    const { review, user, ip, requestId } = payload;
    notifyAdmins(
      'New Patient Review',
      `${review.author_name} submitted a ${review.rating}-star review awaiting approval.`,
      'review'
    );
    await logAuditEvent({
      userId: user ? user.id : null,
      action: 'REVIEW_SUBMITTED',
      details: { reviewId: review.id, authorName: review.author_name, rating: review.rating },
      ip,
      requestId
    });
  });

  // 2. REVIEW_APPROVED
  bus.subscribe(EventTypes.REVIEW_APPROVED, async (payload) => {
    const { reviewId, approved, user, ip, requestId } = payload;
    await logAuditEvent({
      userId: user ? user.id : null,
      action: approved ? 'REVIEW_APPROVED' : 'REVIEW_REJECTED',
      details: { reviewId, approved },
      ip,
      requestId
    });
  });

  // 3. SCREENING_RECORDED
  bus.subscribe(EventTypes.SCREENING_RECORDED, async (payload) => {
    const { screening, patientId, screenedBy, ip, requestId } = payload;

    if (screening.is_visible_to_patient && patientId) {
      try {
        await db.query(
          'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
          [patientId, 'medical', 'New Clinical Examination Added', 'Your latest eye screening records and diagnostic report are now available in your patient portal.']
        );
        sendPushToUser(patientId, {
          title: 'Eye Examination Record Ready',
          body: 'Your doctor has updated your clinical eye screening results.',
          url: '/dashboard'
        }).catch(err => logger.error('[ClinicalListener] Screening push error:', err));
      } catch (err) {
        logger.error('[ClinicalListener] In-app screening notification error:', err);
      }
    }

    await logAuditEvent({
      userId: screenedBy,
      action: 'EYE_SCREENING_RECORDED',
      details: {
        screeningId: screening.id,
        patientId,
        diagnosis: screening.diagnosis
      },
      ip,
      requestId
    });
  });

  // 4. PRESCRIPTION_CREATED
  bus.subscribe(EventTypes.PRESCRIPTION_CREATED, async (payload) => {
    const { prescription, patientId, doctorName, user, ip, requestId } = payload;
    if (patientId) {
      try {
        await db.query(
          'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
          [patientId, 'medical', 'New Optical Prescription Issued', `Dr. ${doctorName || 'Optometrist'} has issued an updated optical prescription for you.`]
        );
        sendPushToUser(patientId, {
          title: 'Optical Prescription Ready',
          body: `New prescription issued by ${doctorName || 'your doctor'}.`,
          url: '/dashboard'
        }).catch(err => logger.error('[ClinicalListener] Prescription push error:', err));
      } catch (err) {
        logger.error('[ClinicalListener] In-app prescription notification error:', err);
      }
    }

    await logAuditEvent({
      userId: user ? user.id : null,
      action: 'PRESCRIPTION_CREATED',
      details: { prescriptionId: prescription.id, patientId, doctorName },
      ip,
      requestId
    });
  });

  // 5. INVOICE_CREATED
  bus.subscribe(EventTypes.INVOICE_CREATED, async (payload) => {
    const { invoice, patientId, amount, description, user, ip, requestId } = payload;
    if (patientId) {
      try {
        await db.query(
          'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
          [patientId, 'billing', 'New Invoice Issued', `An invoice for GHS ${amount} (${description || 'Services'}) has been issued.`]
        );
        sendPushToUser(patientId, {
          title: 'New Billing Invoice',
          body: `Invoice for GHS ${amount} is ready to view.`,
          url: '/dashboard'
        }).catch(err => logger.error('[ClinicalListener] Invoice push error:', err));
      } catch (err) {
        logger.error('[ClinicalListener] In-app invoice notification error:', err);
      }
    }

    await logAuditEvent({
      userId: user ? user.id : null,
      action: 'INVOICE_CREATED',
      details: { invoiceId: invoice.id, patientId, amount, description },
      ip,
      requestId
    });
  });
}

module.exports = { registerClinicalListeners };
