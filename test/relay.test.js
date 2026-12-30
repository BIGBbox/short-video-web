import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {allowedTarget, createRelay} from '../relay/relay.mjs';

const token = 'relay-token-1234567890';
async function withRelay(t, fetchImpl) {
  const server = http.createServer(createRelay({token, fetchImpl}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/`;
}

test('relay only accepts HTTPS Bilibili API, short link and media hosts', () => {
  assert.equal(allowedTarget('https://api.bilibili.com/x/web-interface/view?bvid=BV1qo2LzGE4X').hostname, 'api.bilibili.com');
  assert.equal(allowedTarget('https://upos-sz-mirrorcosov.bilivideo.com/a.mp4').hostname, 'upos-sz-mirrorcosov.bilivideo.com');
  assert.equal(allowedTarget('https://b23.tv/Example').hostname, 'b23.tv');
  for (const bad of ['http://api.bilibili.com/x', 'https://example.org/x', 'https://api.bilibili.com.evil.org/x',
    'https://evilbilivideo.com/a.mp4', 'https://user:pass@api.bilibili.com/x', 'https://api.bilibili.com:8443/x', 'not a url']) {
    assert.equal(allowedTarget(bad), null, bad);
  }
});

test('relay rejects missing token, wrong method and foreign targets without calling upstream', async t => {
  let calls = 0;
  const base = await withRelay(t, async () => { calls++; return new Response('x'); });
  const good = 'https://api.bilibili.com/x/web-interface/view?bvid=BV1qo2LzGE4X';
  assert.equal((await fetch(base + '?url=' + encodeURIComponent(good))).status, 401);
  assert.equal((await fetch(base + '?url=' + encodeURIComponent(good), {headers: {'x-relay-token': 'wrong-token-0000000000'}})).status, 401);
  assert.equal((await fetch(base + '?url=' + encodeURIComponent('https://example.org/x'), {headers: {'x-relay-token': token}})).status, 400);
  assert.equal((await fetch(base, {method: 'POST', headers: {'x-relay-token': token}})).status, 405);
  assert.equal(calls, 0);
});

test('relay forwards Bilibili request headers and strips set-cookie from streamed responses', async t => {
  let seen;
  const base = await withRelay(t, async (url, init) => {
    seen = {url, headers: init.headers, redirect: init.redirect};
    return new Response('0123456789', {status: 206, headers: {
      'content-type': 'video/mp4', 'content-range': 'bytes 0-9/10', etag: '"abc"', 'set-cookie': 'SESSDATA=secret; HttpOnly'
    }});
  });
  const target = 'https://cdn.bilivideo.com/a.mp4';
  const r = await fetch(base + '?url=' + encodeURIComponent(target), {headers: {
    'x-relay-token': token, 'user-agent': 'UA/1', referer: 'https://www.bilibili.com/', cookie: 'buvid3=x', range: 'bytes=0-9'
  }});
  assert.equal(r.status, 206);
  assert.equal(await r.text(), '0123456789');
  assert.equal(r.headers.get('content-range'), 'bytes 0-9/10');
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(seen.url, target);
  assert.equal(seen.redirect, 'manual');
  assert.equal(seen.headers.range, 'bytes=0-9');
  assert.equal(seen.headers.referer, 'https://www.bilibili.com/');
  assert.equal(seen.headers.cookie, 'buvid3=x');
  assert.equal(seen.headers['x-relay-token'], undefined);
});

test('relay reports upstream failure as 502 JSON', async t => {
  const base = await withRelay(t, async () => { throw new TypeError('connect failed'); });
  const r = await fetch(base + '?url=' + encodeURIComponent('https://api.bilibili.com/x/web-interface/view'), {headers: {'x-relay-token': token}});
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /转发|上游|Upstream/);
});
