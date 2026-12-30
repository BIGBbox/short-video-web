'use strict';

const {timingSafeEqual} = require('node:crypto');

// 与 relay/relay.mjs 相同的安全策略：只放行 B 站 API/短链域名，且必须携带正确的 X-Relay-Token。
const HOSTS = new Set(['api.bilibili.com', 'www.bilibili.com', 'm.bilibili.com', 'app.bilibili.com', 'api.biliapi.net', 'api.biliapi.com', 'b23.tv', 'bili2233.cn']);
const SUFFIXES = ['.bilivideo.com', '.bilivideo.cn', '.bilivideo.net', '.edge.mountaintoys.cn'];
const REQUEST_HEADERS = ['user-agent', 'referer', 'cookie', 'range', 'accept'];
const RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'location', 'cache-control'];
const MAX_BODY = 4 * 1024 * 1024;

function allowedTarget(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host) && !SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  return url;
}

function fail(statusCode, error) {
  return {statusCode, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}, body: JSON.stringify({error}), isBase64Encoded: false};
}

exports.main = async (event = {}, context = {}) => {
  // 当前 HTTP 网关把请求放在 context.httpContext；旧格式在 event 上，两者都兼容。
  const http = context && context.httpContext && typeof context.httpContext === 'object' ? context.httpContext : null;
  const method = String((http && http.httpMethod) || event.httpMethod || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return fail(405, 'Method Not Allowed');
  const incoming = {};
  for (const [name, value] of Object.entries((http && http.headers) || event.headers || {})) {
    if (typeof value === 'string') incoming[name.toLowerCase()] = value;
  }
  const expected = Buffer.from(String(process.env.RELAY_TOKEN || ''));
  const supplied = Buffer.from(String(incoming['x-relay-token'] || ''));
  if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return fail(401, 'Unauthorized');
  let rawUrl = null;
  if (http && typeof http.url === 'string') {
    try { rawUrl = new URL(http.url, 'https://relay.invalid').searchParams.get('url'); } catch {}
  }
  if (rawUrl == null) {
    const query = event.queryStringParameters || {};
    rawUrl = Array.isArray(query.url) ? query.url[0] : query.url;
  }
  const target = allowedTarget(rawUrl);
  if (!target) return fail(400, 'Unsupported target');
  const headers = {'accept-encoding': 'identity'};
  for (const name of REQUEST_HEADERS) if (typeof incoming[name] === 'string') headers[name] = incoming[name];
  try {
    const response = await fetch(target.href, {method: 'GET', headers, redirect: 'manual'});
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_BODY) return fail(502, 'Upstream response too large');
    const out = {};
    for (const name of RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null) out[name] = value;
    }
    // 该网关不会按 isBase64Encoded 解码，直接返回 UTF-8 文本（经此转发的都是 B 站 JSON 接口与 302 跳转）。
    return {statusCode: response.status, headers: out, body: buffer.toString('utf8'), isBase64Encoded: false};
  } catch {
    return fail(502, 'Upstream request failed');
  }
};
