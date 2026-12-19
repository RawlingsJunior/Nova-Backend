const crypto = require('crypto');

/**
 * Short-lived, server-side store for pending authentication transactions
 * (patient registration drafts and password-reset authorizations).
 *
 * SEC-01: sensitive values (password hash, contact details, clinical history and the
 * OTP code itself) must never be persisted in browser storage. The client only ever
 * holds an opaque, unguessable reference. Drafts are single-use, expire together with
 * the OTP (10 minutes) and are purged automatically.
 */

const DRAFT_TTL_MS = 10 * 60 * 1000; // 10 minutes — matches the OTP validity window

/**
 * @typedef {{ data: Record<string, unknown>, otp: string, purpose: 'signup' | 'reset', expiresAt: number }} Draft
 */

/** @type {Map<string, Draft>} */
const drafts = new Map();

/** @type {Map<string, number>} */
const usedResetTokens = new Map();

const generateRef = () => crypto.randomBytes(32).toString('hex');

const createDraft = (purpose, data, otp) => {
  const ref = generateRef();
  drafts.set(ref, { data, otp, purpose, expiresAt: Date.now() + DRAFT_TTL_MS });
  return ref;
};

const getDraft = (ref, purpose) => {
  if (!ref || typeof ref !== 'string') return null;
  const draft = drafts.get(ref);
  if (!draft) return null;
  if (draft.expiresAt <= Date.now()) {
    drafts.delete(ref);
    return null;
  }
  if (purpose && draft.purpose !== purpose) return null;
  return draft;
};

const refreshDraftOtp = (ref, otp) => {
  const draft = getDraft(ref);
  if (!draft) return null;
  draft.otp = otp;
  draft.expiresAt = Date.now() + DRAFT_TTL_MS;
  return draft;
};

const deleteDraft = (ref) => {
  drafts.delete(ref);
};

const markResetTokenUsed = (jti) => {
  if (!jti) return;
  usedResetTokens.set(jti, Date.now() + DRAFT_TTL_MS);
};

const isResetTokenUsed = (jti) => {
  if (!jti) return false;
  const expiry = usedResetTokens.get(jti);
  if (!expiry) return false;
  if (expiry <= Date.now()) {
    usedResetTokens.delete(jti);
    return false;
  }
  return true;
};

const cleanup = () => {
  const now = Date.now();
  for (const [ref, draft] of drafts) {
    if (draft.expiresAt <= now) drafts.delete(ref);
  }
  for (const [jti, expiry] of usedResetTokens) {
    if (expiry <= now) usedResetTokens.delete(jti);
  }
};

const cleanupTimer = setInterval(cleanup, 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

module.exports = {
  DRAFT_TTL_MS,
  createDraft,
  getDraft,
  refreshDraftOtp,
  deleteDraft,
  markResetTokenUsed,
  isResetTokenUsed
};
