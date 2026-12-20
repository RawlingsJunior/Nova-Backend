const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SESSION_COOKIE,
  CSRF_COOKIE,
  SESSION_MAX_AGE_MS,
  setSessionCookie,
  parseCookies,
  revokeJti,
  isJtiRevoked,
  invalidateUserSessions,
  isSessionValid
} = require('../session');

const makeRes = () => ({
  cookies: [],
  headers: {},
  set(key, value) { this.headers[key] = value; },
  cookie(name, val, opts) {
    this.cookies.push({ name, val, opts });
  },
  clearCookie(name, opts) {
    this.cookies.push({ name, val: null, opts, cleared: true });
  }
});

test('setSessionCookie sets an HttpOnly session cookie and a JS-readable CSRF cookie', () => {
  const res = makeRes();
  setSessionCookie(res, 'tok');

  const session = res.cookies.find((c) => c.name === SESSION_COOKIE);
  assert.ok(session, 'a session cookie should have been set');
  assert.equal(session.val, 'tok');
  assert.equal(session.opts.httpOnly, true, 'session cookie must be HttpOnly');
  assert.equal(session.opts.maxAge, SESSION_MAX_AGE_MS);
  assert.equal(session.opts.path, '/');

  const csrf = res.cookies.find((c) => c.name === CSRF_COOKIE);
  assert.ok(csrf, 'a CSRF cookie should have been set');
  assert.equal(csrf.opts.httpOnly, false, 'CSRF cookie must be JS-readable');
  assert.equal(typeof csrf.val, 'string');
  assert.ok(csrf.val.length > 0, 'CSRF cookie must carry a non-empty random token');
});

test('parseCookies parses and URL-decodes the cookie header', () => {
  const parsed = parseCookies({
    headers: { cookie: 'a=1; nova_session=xyz; b=hello%20world' }
  });
  assert.deepEqual(parsed, { a: '1', nova_session: 'xyz', b: 'hello world' });
});

test('parseCookies returns an empty object when there is no cookie header', () => {
  assert.deepEqual(parseCookies({ headers: {} }), {});
  assert.deepEqual(parseCookies({}), {});
});

test('revokeJti marks a jti as revoked; unknown/empty jtis are not revoked', () => {
  revokeJti('j1');
  assert.equal(isJtiRevoked('j1'), true);
  assert.equal(isJtiRevoked('unknown'), false);
  assert.equal(isJtiRevoked(undefined), false);
});

test('an already-expired revocation is treated as not revoked', () => {
  revokeJti('j2', Date.now() - 1000);
  assert.equal(isJtiRevoked('j2'), false);
});

test('invalidateUserSessions rejects old sessions but allows newer ones and other users', () => {
  invalidateUserSessions('user-1');
  const now = Math.floor(Date.now() / 1000);

  // Issued an hour before the invalidation point -> rejected.
  assert.equal(isSessionValid({ jti: 'ok', id: 'user-1', iat: now - 3600 }), false);
  // Issued in the future relative to the invalidation point -> allowed.
  assert.equal(isSessionValid({ jti: 'ok2', id: 'user-1', iat: now + 3600 }), true);
  // A different user is unaffected.
  assert.equal(isSessionValid({ jti: 'ok3', id: 'user-2', iat: 0 }), true);
});

test('isSessionValid rejects a revoked jti', () => {
  revokeJti('revoked-1');
  assert.equal(isSessionValid({ jti: 'revoked-1', id: 'x', iat: Date.now() / 1000 }), false);
});

test('isSessionValid returns false for a null/absent session', () => {
  assert.equal(isSessionValid(null), false);
});

test('Render emits host-only partitioned cookies for login, reset and logout', () => {
  const { clearSessionCookie, setResetCookie, clearResetCookie } = require('../session');
  const res = makeRes();
  res.req = { hostname: 'nova-backend-881p.onrender.com' };
  setSessionCookie(res, 'session');
  assert.equal(res.headers['X-CSRF-Token'], res.cookies[1].val);
  setResetCookie(res, 'reset');
  clearSessionCookie(res);
  clearResetCookie(res);
  assert.equal(res.cookies.length, 6);
  for (const { name, val, opts } of res.cookies) {
    const header = require('cookie').serialize(name, val || '', opts);
    assert.match(header, /; Secure/);
    assert.match(header, /; Partitioned/);
    assert.match(header, /; SameSite=None/);
    assert.doesNotMatch(header, /Domain=/);
    if (name !== CSRF_COOKIE) assert.match(header, /; HttpOnly/);
  }
});
