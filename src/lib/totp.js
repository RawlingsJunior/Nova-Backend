const crypto = require('crypto');

/**
 * SEC-02 — opt-in TOTP (RFC 6238) for staff/admin accounts.
 *
 * Implemented on top of Node's built-in `crypto` so no third-party dependency is
 * required. Compatible with Google Authenticator, Authy, 1Password, Microsoft
 * Authenticator and any RFC 6238 client (SHA-1, 6 digits, 30s period).
 *
 * Secrets are stored Base32-encoded (the format authenticator apps expect).
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DIGITS = 6;
const PERIOD_SECONDS = 30;

const base32Encode = (buffer) => {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
};

const base32Decode = (input) => {
  const clean = String(input || '').toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

/** Generate a fresh Base32 secret (160 bits, the RFC 4226 recommended length). */
const generateSecret = () => base32Encode(crypto.randomBytes(20));

/** HOTP — RFC 4226 one-time password for a given counter. */
const hotp = (secret, counter) => {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return (binary % 10 ** DIGITS).toString().padStart(DIGITS, '0');
};

/** Current TOTP for a secret (used by tests / diagnostics). */
const generateToken = (secret, timestamp = Date.now()) =>
  hotp(secret, Math.floor(timestamp / 1000 / PERIOD_SECONDS));

/**
 * Verify a submitted code, tolerating one period of clock drift in each
 * direction (±30s) — the RFC 6238 recommended window.
 */
const verifyToken = (secret, token, window = 1, timestamp = Date.now()) => {
  if (!secret || !token) return false;
  const normalized = String(token).replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;

  const counter = Math.floor(timestamp / 1000 / PERIOD_SECONDS);
  for (let drift = -window; drift <= window; drift += 1) {
    if (hotp(secret, counter + drift) === normalized) return true;
  }
  return false;
};

/** Build the `otpauth://` URI consumed by authenticator apps. */
const keyUri = (accountName, issuer, secret) => {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const issuerParam = encodeURIComponent(issuer);
  return (
    `otpauth://totp/${label}?secret=${secret}` +
    `&issuer=${issuerParam}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD_SECONDS}`
  );
};

module.exports = {
  DIGITS,
  PERIOD_SECONDS,
  generateSecret,
  generateToken,
  verifyToken,
  keyUri
};
