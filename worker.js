import {parseShare, fileName} from './public/share.js';
import {DownloadError, mediaURL, readText, resolve, upstream} from './sources.js';

const defaultMaxFileMB = 512;
const maxAllowedFileMB = 4096;
const qualities = ['720p', '1080p', 'original'];
const noCache = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'};

function maxFileMB(env) {
  const value = Number(env?.MAX_FILE_MB);
  return Number.isInteger(value) && value >= 1 && value <= maxAllowedFileMB ? value : defaultMaxFileMB;
}

function failure(message, status) {
  return Response.json({error:message}, {status, headers:noCache});
}

function handleError(error) {
  if (error instanceof DownloadError) return failure(error.message,error.status);
  if (error instanceof SyntaxError) return failure('请求格式错误。',400);
  if (['AbortError','TimeoutError'].includes(error.name)) return failure('连接平台超时，请稍后重试。',504);
  return failure('暂时无法连接视频平台，请稍后重试。',502);
}

async function allowedRate(env, request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  return (await env.DOWNLOAD_LIMIT.limit({key:ip})).success;
}

function describe(response, video, site, offset, limitMB) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['video/mp4','application/octet-stream','video/x-m4v'].includes(type)) throw new DownloadError('未获取到 MP4 视频，平台可能要求验证。');
  const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (response.status === 206 && !range || offset && response.status !== 206 || Number(range?.[1] || 0) !== offset) {
    throw new DownloadError('视频源不支持从此处继续，请取消后重新下载。',409);
  }
  const size = Number(range?.[3] ?? response.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= offset || range && Number(range[2]) !== size-1) throw new DownloadError('平台未返回完整视频，请稍后重试。',502);
  if (size > limitMB * 1024 * 1024) throw new DownloadError(`单次最多下载 ${limitMB} MB，请选择较低画质。`,413);
  const text = (s,n) => Array.from(String(s).toWellFormed().trim()).slice(0,n).join('');
  const etag = response.headers.get('etag');
  const version = [site,video.id,video.cid,video.quality,size,etag?.startsWith('W/') ? '' : etag].join(':');
  return {site, id:video.id, title:text(video.title || site+'视频',100), author:text(video.author || site+'用户',40),
    quality:video.quality, size, start:offset, version};
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'short-video-download.dins.uk') {
      url.hostname = 'vd.dins.uk';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname === '/api/config') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return failure('请求方法不支持。',405);
      return Response.json({maxFileMB:maxFileMB(env)}, {headers:noCache});
    }
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') return failure('请在本站提交下载。',403);

    // 手机端原生下载前的轻量预检：只解析元数据，提前暴露平台错误并拿到标题。
    if (url.pathname === '/api/resolve') {
      if (request.method !== 'POST') return failure('请从下载页面提交链接。',405);
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return failure('请求格式错误。',415);
      try {
        if (!(await allowedRate(env, request))) return failure('操作频繁，请稍等一分钟再试。',429);
        const input = JSON.parse(await readText(request,16384));
        const ref = parseShare(input?.text);
        if (!ref) return failure('请粘贴抖音、B站或快手的视频分享链接。',400);
        const quality = input.quality ?? '720p';
        if (!qualities.includes(quality)) return failure('画质或下载位置无效。',400);
        const video = await resolve(ref,quality,AbortSignal.timeout(19000),env);
        const result = {site:ref.site, title:video.title, author:video.author, quality:video.quality, id:video.id};
        if (ref.site === '抖音') {
          // 浏览器直连抖音 play 会因中间 302 缺少 CORS 头失败，先在服务端跟随跳转拿到最终 CDN 地址
          try {
            const probe = await upstream(video.url, ref.site, 'media', AbortSignal.timeout(12000), 'bytes=0-0', env);
            result.directUrl = mediaURL(probe.url, ref.site);
            await probe.body?.cancel();
          } catch {}
        } else if (ref.site !== 'B站') {
          result.directUrl = mediaURL(video.url, ref.site);
        }
        return Response.json(result, {headers:noCache});
      } catch (error) {
        return handleError(error);
      }
    }

    if (url.pathname !== '/api/download') return failure('找不到该地址。',404);
    if (request.method !== 'GET' && request.method !== 'POST') return failure('请从下载页面提交链接。',405);
    const native = request.method === 'GET';
    if (!native && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return failure('请求格式错误。',415);
    try {
      if (!(await allowedRate(env, request))) return failure('操作频繁，请稍等一分钟再试。',429);
      const input = native
        ? {text:url.searchParams.get('text') || '', quality:url.searchParams.get('quality') || '720p', offset:Number(url.searchParams.get('offset') || 0)}
        : JSON.parse(await readText(request,16384));
      const ref = parseShare(input?.text);
      if (!ref) return failure('请粘贴抖音、B站或快手的视频分享链接。',400);
      const {quality = '720p', offset = 0} = input;
      const limitMB = maxFileMB(env);
      if (!qualities.includes(quality) || !Number.isSafeInteger(offset) || offset < 0 || offset >= limitMB * 1024 * 1024) return failure('画质或下载位置无效。',400);
      const video = await resolve(ref,quality,AbortSignal.timeout(19000),env);
      const controller = new AbortController();
      const deadline = setTimeout(()=>controller.abort(),15000);
      let stream;
      try {
        try { stream = await upstream(video.url,ref.site,'media',controller.signal,`bytes=${offset}-`,env); }
        catch (error) {
          if (!video.fallbackUrl || controller.signal.aborted) throw error;
          stream = await upstream(video.fallbackUrl,ref.site,'media',controller.signal,`bytes=${offset}-`,env);
        }
      } finally { clearTimeout(deadline); }
      try {
        const info = describe(stream,video,ref.site,offset,limitMB);
        const headers = {...noCache,
          'Content-Type':'video/mp4', 'X-Video':encodeURIComponent(JSON.stringify(info)),
          'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(fileName(info)).replace(/'/g,'%27')}`
        };
        // 浏览器原生下载需要 Content-Length 才能显示百分比进度
        if (native) headers['Content-Length'] = String(info.size - offset);
        return new Response(stream.body,{headers});
      } catch (error) {
        await stream.body?.cancel();
        throw error;
      }
    } catch (error) {
      return handleError(error);
    }
  }
};
