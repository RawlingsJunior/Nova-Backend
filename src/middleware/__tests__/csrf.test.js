const test = require('node:test');
const assert = require('node:assert/strict');

const { csrfProtection } = require('../csrf');

const makeReq = ({ method = 'GET', headers = {} } = {}) => ({
  method,
  headers,
  header(name) {
    return this.headers[name.toLowerCase()];
  }
});

const makeRes = () => ({
  statusCode: undefined,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  }
});

const run = (req) => {
  const res = makeRes();
  let nextCalled = false;
  let nextArg;
  csrfProtection(req, res, (arg) => {
    nextCalled = true;
    nextArg = arg;
  });
  return { res, nextCalled, nextArg };
};

// The middleware reads ALLOWED_ORIGINS at call time; keep it unset by default so
// the origin allowlisting step is skipped unless a test opts in explicitly.
test.beforeEach(() => {
  delete process.env.ALLOWED_ORIGINS;
});

test('GET (safe method) is allowed without CSRF checks', () => {
  const { res, nextCalled } = run(makeReq({ method: 'GET', headers: {} }));
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, undefined);
  assert.equal(res.body, undefined);
});

test('POST with no session cookie is not CSRF-guarded', () => {
  const { res, nextCalled } = run(makeReq({ method: 'POST', headers: {} }));
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, undefined);
});

test('Bearer-authenticated POST is skipped even with a session cookie present', () => {
  const { res, nextCalled } = run(
    makeReq({
      method: 'POST',
      headers: { cookie: 'nova_session=abc', authorization: 'Bearer x' }
    })
  );
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, undefined);
});

test('cookie POST without a CSRF token is rejected with 403 CSRF_TOKEN', () => {
  const { res, nextCalled } = run(
    makeReq({ method: 'POST', headers: { cookie: 'nova_session=abc' } })
  );
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'CSRF_TOKEN');
});

test('cookie POST with a mismatched CSRF token is rejected with 403 CSRF_TOKEN', () => {
  const { res, nextCalled } = run(
    makeReq({
      method: 'POST',
      headers: {
        cookie: 'nova_session=abc; nova_csrf=zzz',
        'x-csrf-token': 'yyy'
      }
    })
  );
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'CSRF_TOKEN');
});

test('cookie POST with a matching CSRF token is allowed', () => {
  const { res, nextCalled } = run(
    makeReq({
      method: 'POST',
      headers: {
        cookie: 'nova_session=abc; nova_csrf=zzz',
        'x-csrf-token': 'zzz'
      }
    })
  );
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, undefined);
});

test('Origin allowlisting rejects disallowed origins and allows configured ones', () => {
  const previous = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = 'https://example.com';
  try {
    const blocked = run(
      makeReq({
        method: 'POST',
        headers: {
          cookie: 'nova_session=abc; nova_csrf=zzz',
          'x-csrf-token': 'zzz',
          origin: 'https://evil.com'
        }
      })
    );
    assert.equal(blocked.nextCalled, false);
    assert.equal(blocked.res.statusCode, 403);
    assert.equal(blocked.res.body.error, 'CSRF_ORIGIN');

    const allowed = run(
      makeReq({
        method: 'POST',
        headers: {
          cookie: 'nova_session=abc; nova_csrf=zzz',
          'x-csrf-token': 'zzz',
          origin: 'https://example.com'
        }
      })
    );
    assert.equal(allowed.nextCalled, true);
    assert.equal(allowed.res.statusCode, undefined);
  } finally {
    if (previous === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = previous;
  }
});
