const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

function setup(verifyResult = { success: true, hostname: 'thezovaedits.vercel.app' }) {
  let handler;
  const calls = [];
  const env = {
    TURNSTILE_SECRET_KEY: 'test-secret',
    SUPABASE_URL: 'https://test.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key'
  };
  const context = vm.createContext({
    Deno: { env: { get: key => env[key] }, serve: fn => { handler = fn; } },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.includes('siteverify')) return Response.json(verifyResult);
      return Response.json('booking-id');
    },
    Response, Request, TextEncoder, console
  });
  const source = fs.readFileSync('supabase/functions/zova-booking/index.ts', 'utf8');
  vm.runInContext(stripTypeScriptTypes(source), context);
  return { handler, calls, env };
}

function request(body) {
  return new Request('https://test.invalid', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('only a verified token for the production hostname can create a guest booking', async () => {
  const { handler, calls } = setup();
  const response = await handler(request({ token: 'valid', booking: { name: 'Test' } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 'booking-id' });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].options.body).p_booking.name, 'Test');
});

test('the verified preview hostname is accepted', async () => {
  const { handler, calls } = setup({
    success: true, hostname: 'thezovaedits-2cxv8kpxs-zovaeidts.vercel.app'
  });
  assert.equal((await handler(request({ token: 'valid', booking: {} }))).status, 200);
  assert.equal(calls.length, 2);
});

test('missing, failed, or wrong-host verification cannot reach the database', async () => {
  for (const result of [{ success: false }, { success: true, hostname: 'wrong.example' }]) {
    const { handler, calls } = setup(result);
    assert.equal((await handler(request({ token: 'bad', booking: {} }))).status, 403);
    assert.equal(calls.length, 1);
  }
  const { handler, calls } = setup();
  assert.equal((await handler(request({ booking: {} }))).status, 400);
  assert.equal(calls.length, 0);
});

test('missing server configuration fails closed', async () => {
  const { handler, calls, env } = setup();
  delete env.TURNSTILE_SECRET_KEY;
  assert.equal((await handler(request({ token: 'test', booking: {} }))).status, 503);
  assert.equal(calls.length, 0);
});
