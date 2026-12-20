const test = require('node:test');
const assert = require('node:assert/strict');
const { validationResult } = require('express-validator');
const { loginValidation } = require('../validation');
const { sanitizeBody } = require('../sanitize');

test('login preserves signup email aliases and the exact password', async () => {
  const password = '  Example<test>42!  ';
  const req = { body: sanitizeBody({ email: ' First.Last+Clinic@Gmail.com ', password }, '/api/auth/login') };
  for (const rule of loginValidation) await rule.run(req);
  assert.ok(validationResult(req).isEmpty());
  assert.equal(req.body.email, 'first.last+clinic@gmail.com');
  assert.equal(req.body.password, password);
});

test('password creation and resets preserve the same characters as login', () => {
  for (const route of ['send-otp', 'admin-create-user', 'update-password', 'reset-password', 'admin-reset-password']) {
    const input = 'A1<abc>! ';
    const body = sanitizeBody({
      password: input, currentPassword: input, newPassword: input, fullName: '<b>Example</b>'
    }, '/api/auth/' + route);
    assert.equal(body.password, input);
    assert.equal(body.currentPassword, input);
    assert.equal(body.newPassword, input);
    assert.equal(body.fullName, 'Example');
  }
  assert.equal(sanitizeBody({ password: '<b>Example</b>' }, '/api/cms').password, 'Example');
});

test('password validation rejects empty or malformed input without echoing it', async () => {
  for (const password of ['', undefined, { secret: 'private' }]) {
    const req = { body: { email: 'user@example.org', password } };
    for (const rule of loginValidation) await rule.run(req);
    const errors = validationResult(req).array();
    assert.equal(errors.length, 1);
    assert.equal(errors[0].path, 'password');
    assert.ok(!('value' in errors[0]));
  }
});
