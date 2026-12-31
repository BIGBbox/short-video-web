// 手机端直连下载：把国内 CDN 的跨域视频流包装成同源附件响应，让浏览器原生下载管理器直接保存（带文件名、单次进度）。
const allowedDomains = ['douyinvod.com','zjcdn.com','ctydoh.cn','kwimgs.com','ksapisrv.com','kwaicdn.com','gifshow.com','ksyuncdn.com','yximgs.com'];
const allowedHost = host => allowedDomains.some(domain => host === domain || host.endsWith('.' + domain));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname !== '/__save') return;
  event.respondWith(save(url));
});

async function save(url) {
  const fail = (status, message) => new Response(message, {status, headers:{'content-type':'text/plain; charset=utf-8', 'cache-control':'no-store'}});
  let target;
  try { target = new URL(url.searchParams.get('u') || ''); } catch {}
  if (!target || target.protocol !== 'https:' || !allowedHost(target.hostname.toLowerCase())) return fail(400, 'bad target');
  try {
    const upstream = await fetch(target.href, {credentials:'omit', referrerPolicy:'no-referrer'});
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      return fail(502, 'upstream error');
    }
    const name = url.searchParams.get('n') || 'video.mp4';
    const headers = {
      'Content-Type': 'video/mp4',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'no-store'
    };
    const length = upstream.headers.get('content-length');
    if (length) headers['Content-Length'] = length;
    return new Response(upstream.body, {status: 200, headers});
  } catch {
    return fail(502, 'upstream failed');
  }
}
