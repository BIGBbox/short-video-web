import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
process.env.RELAY_TOKEN = 'relay-token-1234567890';
const {main} = require('../relay/cloudbase/functions/bili-relay/index.js');

// 与 CloudBase HTTP 网关实际调用格式一致：请求信息在 context.httpContext。
function call(query, headers = {}, method = 'GET') {
  const url = 'https://relay.example.test/bili-relay?' + new URLSearchParams(query).toString();
  return main({}, {httpContext: {url, httpMethod: method, headers}});
}
const authed = {'x-relay-token': 'relay-token-1234567890'};

test('rejects bad token, wrong method and foreign targets without calling upstream', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('x'); });
  assert.equal((await call({url: 'https://api.bilibili.com/x/web-interface/view'})).statusCode, 401);
  assert.equal((await call({url: 'https://api.bilibili.com/x/web-interface/view'}, {'x-relay-token': 'wrong-token-00000000'})).statusCode, 401);
  assert.equal((await call({url: 'https://example.org/x'}, authed)).statusCode, 400);
  assert.equal((await call({url: 'https://api.bilibili.com/x/web-interface/view'}, authed, 'POST')).statusCode, 405);
  assert.equal(calls, 0);
});

test('relays Bilibili JSON response with forwarded headers and no set-cookie', async t => {
  let seen;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen = {url, init};
    return new Response('{"code":0,"data":{"bvid":"BV1qo2LzGE4X"}}', {status: 200, headers: {
      'content-type': 'application/json; charset=utf-8', 'set-cookie': 'secret=1; HttpOnly', 'x-powered-by': 'internal'
    }});
  });
  const r = await call({url: 'https://api.bilibili.com/x/web-interface/view?bvid=BV1qo2LzGE4X'}, {
    ...authed, 'user-agent': 'UA/1', referer: 'https://www.bilibili.com/', cookie: 'buvid3=x', accept: 'application/json'
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.isBase64Encoded, false);
  assert.equal(r.body, '{"code":0,"data":{"bvid":"BV1qo2LzGE4X"}}');
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(r.headers['set-cookie'], undefined);
  assert.equal(r.headers['x-powered-by'], undefined);
  assert.equal(seen.url, 'https://api.bilibili.com/x/web-interface/view?bvid=BV1qo2LzGE4X');
  assert.equal(seen.init.redirect, 'manual');
  assert.equal(seen.init.headers['accept-encoding'], 'identity');
  assert.equal(seen.init.headers.cookie, 'buvid3=x');
  assert.equal(seen.init.headers.referer, 'https://www.bilibili.com/');
  assert.equal(seen.init.headers['x-relay-token'], undefined);
});

test('passes through short-link redirect with status and Location header', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 302, headers: {location: 'https://www.bilibili.com/video/BV1qo2LzGE4X'}}));
  const r = await call({url: 'https://b23.tv/BV1qo2LzGE4X'}, authed);
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, 'https://www.bilibili.com/video/BV1qo2LzGE4X');
});

test('also accepts documented event-style requests with queryStringParameters', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"code":0}', {status: 200, headers: {'content-type': 'application/json'}}));
  const r = await main({httpMethod: 'GET', headers: authed, queryStringParameters: {url: 'https://api.bilibili.com/x/web-interface/view?bvid=BV1qo2LzGE4X'}}, {});
  assert.equal(r.statusCode, 200);
});

test('reports upstream failure as 502 JSON', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('connect failed'); });
  const r = await call({url: 'https://api.bilibili.com/x/web-interface/view'}, authed);
  assert.equal(r.statusCode, 502);
  assert.equal(r.isBase64Encoded, false);
  assert.match(JSON.parse(r.body).error, /Upstream/);
});
