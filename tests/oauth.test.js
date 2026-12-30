const test = require('node:test');
const assert = require('node:assert/strict');
const oauthMod = require('../server/peripheral/adapters/oauth.routes');
const {
  parseOAuthPayload,
  resolveRedirectUri,
  sanitizeOAuthNickname,
  normalizeAvatarUrl,
  unwrapOAuthSecret,
  extractOAuthError
} = oauthMod._internals;

test('parseOAuthPayload handles JSON, QQ JSONP, query string, and errors', () => {
  assert.deepEqual(parseOAuthPayload({ access_token: 'abc' }), { access_token: 'abc' });
  assert.deepEqual(parseOAuthPayload('{"openid":"123"}'), { openid: '123' });
  assert.deepEqual(
    parseOAuthPayload('callback( {"client_id":"100","openid":"ABC999"} );'),
    { client_id: '100', openid: 'ABC999' }
  );
  assert.deepEqual(
    parseOAuthPayload('access_token=TOK123&expires_in=7776000&refresh_token=REF'),
    { access_token: 'TOK123', expires_in: '7776000', refresh_token: 'REF' }
  );
  const errObj = parseOAuthPayload('callback( {"error":100019,"error_description":"code is invalid"} );');
  assert.equal(errObj.error, 100019);
  assert.equal(extractOAuthError(errObj), 'code is invalid');
  assert.deepEqual(parseOAuthPayload(''), {});
  assert.deepEqual(parseOAuthPayload(null), {});
});

test('resolveRedirectUri prefers explicit config and falls back to siteBaseUrl', () => {
  assert.equal(
    resolveRedirectUri({ siteBaseUrl: 'https://a.example' }, 'qq', { redirect_uri: 'https://custom.example/cb' }),
    'https://custom.example/cb'
  );
  assert.equal(
    resolveRedirectUri({ siteBaseUrl: 'https://a.example' }, 'qq', {}),
    'https://a.example/oauth/callback/qq'
  );
});

test('unwrapOAuthSecret rejects empty secret and raw ENC ciphertext on decrypt failure', () => {
  assert.equal(unwrapOAuthSecret('').ok, false);
  assert.equal(unwrapOAuthSecret('plain-secret').ok, true);
  assert.equal(unwrapOAuthSecret('ENC:bad-ciphertext-cannot-decrypt').ok, false);
});

test('sanitizeOAuthNickname and normalizeAvatarUrl harden values', () => {
  assert.equal(sanitizeOAuthNickname('<script>Bob</script>', 'fb'), 'scriptBob/script');
  assert.equal(normalizeAvatarUrl('http://q.qlogo.cn/a.png'), 'https://q.qlogo.cn/a.png');
});
