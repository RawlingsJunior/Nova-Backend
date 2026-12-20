const test = require('node:test');
const assert = require('node:assert/strict');

const { generateSecret, generateToken, verifyToken, keyUri } = require('../totp');

// RFC 6238 Appendix B reference secret is the ASCII string "12345678901234567890",
// which Base32-encodes to the constant below.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

// [unix seconds, expected 6-digit TOTP] — SHA-1 column of the RFC 6238 table.
const RFC_VECTORS = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130']
];

test('generateToken matches the RFC 6238 SHA-1 reference vectors', () => {
  for (const [seconds, expected] of RFC_VECTORS) {
    assert.equal(
      generateToken(RFC_SECRET, seconds * 1000),
      expected,
      `TOTP for t=${seconds} should be ${expected}`
    );
  }
});

test('verifyToken accepts the current code and rejects invalid input', () => {
  const now = 1111111111 * 1000;
  assert.equal(verifyToken(RFC_SECRET, '050471', 1, now), true);
  assert.equal(verifyToken(RFC_SECRET, '000000', 1, now), false);
  assert.equal(verifyToken(RFC_SECRET, 'abc123', 1, now), false);
  assert.equal(verifyToken(RFC_SECRET, '', 1, now), false);
  assert.equal(verifyToken('', '050471', 1, now), false);
});

test('verifyToken tolerates one period of clock drift in each direction', () => {
  const now = 1111111111 * 1000;
  const previousPeriod = generateToken(RFC_SECRET, now - 30000);
  const twoPeriodsBack = generateToken(RFC_SECRET, now - 60000);

  // The previous period's code is still accepted (client clock slightly behind).
  assert.equal(verifyToken(RFC_SECRET, previousPeriod, 1, now), true);
  // Two periods away falls outside the ±1 window.
  assert.equal(verifyToken(RFC_SECRET, twoPeriodsBack, 1, now), false);
});

test('generateSecret returns a fresh Base32 secret of the expected shape', () => {
  const a = generateSecret();
  const b = generateSecret();
  assert.match(a, /^[A-Z2-7]{32}$/);
  assert.notEqual(a, b, 'secrets must be randomly generated');
});

test('keyUri builds a scannable otpauth URI', () => {
  const uri = keyUri('admin@novaeyecareservice.com', 'NOVA Eye Care', RFC_SECRET);
  assert.ok(uri.startsWith('otpauth://totp/NOVA%20Eye%20Care%3Aadmin%40novaeyecareservice.com?'));
  assert.ok(uri.includes(`secret=${RFC_SECRET}`));
  assert.ok(uri.includes('issuer=NOVA%20Eye%20Care'));
  assert.ok(uri.includes('algorithm=SHA1'));
  assert.ok(uri.includes('digits=6'));
  assert.ok(uri.includes('period=30'));
});
