import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';

const hosts = new Set(['api.bilibili.com','www.bilibili.com','m.bilibili.com','app.bilibili.com','api.biliapi.net','api.biliapi.com','b23.tv','bili2233.cn']);
const suffixes = ['.bilivideo.com','.bilivideo.cn','.bilivideo.net','.edge.mountaintoys.cn'];
const requestHeaders = ['user-agent','referer','cookie','range','accept'];
const responseHeaders = ['content-type','content-length','content-range','accept-ranges','etag','last-modified','location','cache-control'];

export function allowedTarget(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!hosts.has(host) && !suffixes.some(suffix => host.endsWith(suffix))) return null;
  return url;
}

export function createRelay({token, fetchImpl = fetch}) {
  if (typeof token !== 'string' || token.length < 16) throw new Error('RELAY_TOKEN 至少需要 16 个字符');
  const expected = Buffer.from(token);
  return async function handle(req, res) {
    const send = (status, error) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      res.end(JSON.stringify({error}));
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method Not Allowed');
    const supplied = Buffer.from(String(req.headers['x-relay-token'] || ''));
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return send(401, 'Unauthorized');
    let target = null;
    try { target = allowedTarget(new URL(req.url, 'http://relay').searchParams.get('url')); } catch {}
    if (!target) return send(400, 'Unsupported target');
    const headers = {'accept-encoding':'identity'};
    for (const name of requestHeaders) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
    try {
      const response = await fetchImpl(target.href, {method:'GET', headers, redirect:'manual'});
      const out = {};
      for (const name of responseHeaders) {
        const value = response.headers.get(name);
        if (value !== null) out[name] = value;
      }
      res.writeHead(response.status, out);
      if (req.method === 'HEAD' || !response.body) {
        await response.body?.cancel();
        return res.end();
      }
      const body = Readable.fromWeb(response.body);
      res.on('close', () => body.destroy());
      body.on('error', () => res.destroy());
      body.pipe(res);
    } catch {
      send(502, 'Upstream request failed');
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.RELAY_TOKEN || '';
  if (token.length < 16) {
    console.error('请先设置至少 16 位的 RELAY_TOKEN，例如 PowerShell：$env:RELAY_TOKEN="随机长字符串"; node relay/relay.mjs');
    process.exit(1);
  }
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8899);
  const server = http.createServer(createRelay({token}));
  server.listen(port, host, () => console.log(`B站转发已启动：http://${host}:${port}`));
}
