const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../config/db');
const { generateSecret, generateToken } = require('../totp');
const { mfaSetup, mfaEnable } = require('../../controllers/authController');

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; }
  };
}

test('replacement requires the active factor before staging a secret', async t => {
  const active = generateSecret();
  const query = t.mock.method(db, 'query', async sql => ({
    rows: sql.startsWith('SELECT') ? [{ mfa_enabled: true, mfa_secret: active }]
      : [{ email: 'test@example.org', mfa_enabled: true }]
  }));
  const req = { user: { id: 1 }, body: {} };
  const denied = response();
  await mfaSetup(req, denied);
  assert.equal(denied.statusCode, 400);
  assert.equal(query.mock.callCount(), 1);
  req.body.currentCode = generateToken(active);
  const staged = response();
  await mfaSetup(req, staged);
  assert.equal(staged.body.mfaEnabled, true);
  assert.notEqual(staged.body.secret, active);
  const [sql, params] = query.mock.calls[2].arguments;
  assert.match(sql, /SET mfa_pending_secret/);
  assert.doesNotMatch(sql.split('WHERE')[0], /mfa_enabled|mfa_secret/);
  assert.deepEqual(params, [staged.body.secret, 1, true, active]);
});

test('expired or superseded enrollment cannot be confirmed', async t => {
  const pending = generateSecret();
  const query = t.mock.method(db, 'query', async sql => ({
    rows: sql.startsWith('SELECT') ? [{ mfa_pending_secret: pending }] : []
  }));
  const res = response();
  await mfaEnable({ user: { id: 1 }, body: { code: generateToken(pending) } }, res);
  assert.equal(res.statusCode, 409);
  const [sql, params] = query.mock.calls[1].arguments;
  assert.match(sql, /mfa_pending_secret = \$2 AND mfa_pending_until > NOW/);
  assert.deepEqual(params, [1, pending]);
});
