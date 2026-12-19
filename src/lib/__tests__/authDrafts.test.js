const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DRAFT_TTL_MS,
  createDraft,
  getDraft,
  refreshDraftOtp,
  deleteDraft,
  markResetTokenUsed,
  isResetTokenUsed
} = require('../authDrafts');

test('createDraft returns an opaque 64-char hex ref and stores the data + otp', () => {
  const data = { password: 'secret' };
  const ref = createDraft('signup', data, '123456');

  assert.match(ref, /^[0-9a-f]{64}$/);

  const draft = getDraft(ref, 'signup');
  assert.ok(draft, 'draft should be retrievable');
  assert.deepEqual(draft.data, data);
  assert.equal(draft.otp, '123456');
  assert.equal(draft.purpose, 'signup');
});

test('getDraft rejects a purpose mismatch', () => {
  const ref = createDraft('signup', { a: 1 }, '111111');
  assert.equal(getDraft(ref, 'reset'), null);
});

test('getDraft returns null for a nonexistent ref', () => {
  assert.equal(getDraft('nonexistent'), null);
});

test('deleteDraft makes a draft single-use', () => {
  const ref = createDraft('signup', { a: 1 }, '111111');
  deleteDraft(ref);
  assert.equal(getDraft(ref), null);
});

test('refreshDraftOtp updates the stored OTP and returns the draft', () => {
  const ref = createDraft('signup', { a: 1 }, '111111');
  const updated = refreshDraftOtp(ref, '654321');

  assert.ok(updated, 'refreshDraftOtp should return the updated draft');
  assert.equal(updated.otp, '654321');
  assert.equal(getDraft(ref).otp, '654321');
});

test('drafts expire after DRAFT_TTL_MS', () => {
  const realNow = Date.now;
  const T = 1_000_000_000_000;
  try {
    Date.now = () => T;
    const ref = createDraft('signup', { a: 1 }, '111111');
    assert.ok(getDraft(ref), 'draft should exist before expiry');

    Date.now = () => T + DRAFT_TTL_MS + 1000;
    assert.equal(getDraft(ref), null);
  } finally {
    Date.now = realNow;
  }
});

test('markResetTokenUsed / isResetTokenUsed track single-use reset tokens', () => {
  markResetTokenUsed('jti-1');
  assert.equal(isResetTokenUsed('jti-1'), true);
  assert.equal(isResetTokenUsed('other'), false);
  assert.equal(isResetTokenUsed(undefined), false);
});

test('DRAFT_TTL_MS is ten minutes', () => {
  assert.equal(DRAFT_TTL_MS, 10 * 60 * 1000);
});
