import {parseShare} from './public/share.js';

export class DownloadError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

const sites = {
  '抖音': {referer:'https://www.iesdouyin.com/', pages:['douyin.com','iesdouyin.com'], media:['douyinvod.com','zjcdn.com','douyinpic.com','bytecdn.cn','bytevcloud.com','douyin.com','ctydoh.cn']},
  '快手': {referer:'https://v.kuaishou.com/', pages:['kuaishou.com','chenzhongtech.com','gifshow.com'], media:['kwimgs.com','ksapisrv.com','kwaicdn.com','gifshow.com','ksyuncdn.com','yximgs.com']},
  'B站': {referer:'https://www.bilibili.com/', pages:['b23.tv','bili2233.cn','bilibili.com'], media:['bilivideo.com','bilivideo.cn','bilivideo.net','edge.mountaintoys.cn']}
};
const mobileUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const unavailable = '作品不存在、已删除或未公开，请检查链接。';
const restricted = '该作品不允许下载或需要登录，请在原平台查看。';
const unsupported = '仅支持公开视频，暂不支持图文、直播和付费内容。';
const invalidData = '分享页没有提供可用的视频，请检查作品是否公开。';

function safeURL(value, site, kind, base) {
  if (!URL.canParse(value, base)) throw new DownloadError(invalidData);
  const url = new URL(value, base);
  if (url.protocol === 'http:') url.protocol = 'https:';
  const play = site === '抖音' && kind === 'media' && url.hostname === 'aweme.snssdk.com' && /^\/aweme\/v1\/play(?:wm)?\/$/.test(url.pathname);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    !(play || sites[site][kind].some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain)))) {
    throw new DownloadError('平台返回了不支持的地址，已停止下载。');
  }
  return url;
}

// 解析后的媒体地址必须是该平台的允许域名；相对协议地址按平台 Referer 补全为 https。
export function mediaURL(value, site) {
  return safeURL(value, site, 'media', sites[site].referer).href;
}

// BILI_RELAY 可选：配置后 B 站请求经外部转发（如家庭宽带上的 relay/relay.mjs + cloudflared 隧道）。
function relayFor(site, env) {
  if (site !== 'B站' || !env?.BILI_RELAY) return null;
  try {
    const base = new URL(env.BILI_RELAY);
    if (!['https:', 'http:'].includes(base.protocol)) return null;
    return {base, token:String(env.BILI_RELAY_TOKEN || '')};
  } catch {
    return null;
  }
}

async function fetchUpstream(value, site, kind, signal, range, relay) {
  let url = safeURL(value, site, kind, sites[site].referer);
  const headers = {Referer:sites[site].referer, 'Accept-Encoding':'identity'};
  headers['User-Agent'] = site === 'B站' ? desktopUA : mobileUA;
  // 匿名设备标识，避免云机房出口未带 Cookie 时被 B 站接口风控（HTTP 412）。
  if (site === 'B站') headers.Cookie = `buvid3=${crypto.randomUUID()}infoc`;
  if (range) headers.Range = range;
  for (let i = 0; i < 6; i++) {
    const endpoint = new URL(relay ? relay.base.href : url.href);
    if (relay) endpoint.searchParams.set('url', url.href);
    const r = await fetch(endpoint.href, {headers: relay ? {...headers, 'X-Relay-Token': relay.token} : headers, redirect:'manual', signal});
    if (r.ok) return r;
    await r.body?.cancel();
    if ([301,302,303,307,308].includes(r.status) && r.headers.has('location')) {
      url = safeURL(r.headers.get('location'), site, kind, url);
      if (kind === 'pages') {
        const ref = parseShare(url.href);
        if (ref?.site === site && !isShort(ref.url)) return ref;
      }
      continue;
    }
    if (r.status === 416) throw new DownloadError('当前视频不支持续传，请取消后重新下载。',409);
    if (relay && r.status === 401) throw new DownloadError('B站转发代理令牌无效，请检查 BILI_RELAY_TOKEN。',502);
    if ([401,403,412,429,451].includes(r.status)) {
      const blocked = new DownloadError(`${site}${kind === 'media' ? '视频源' : '分享接口'}限制了本次访问或需要验证（${r.status}），请稍后再试。`,502);
      blocked.blocked = true;
      throw blocked;
    }
    if (r.status === 404 || r.status === 410) throw new DownloadError(unavailable);
    throw new DownloadError(`${site}暂时无法响应（${r.status}），请稍后重试。`,502);
  }
  throw new DownloadError('链接跳转次数过多，请粘贴作品详情页链接。');
}

export async function upstream(value, site, kind, signal, range, env) {
  const relay = relayFor(site, env);
  if (!relay) return fetchUpstream(value, site, kind, signal, range, null);
  // 视频 CDN 与短链（b23.tv 等）可从 Cloudflare 直连，直连更快且不占转发带宽；被拦截时再回退到转发。
  // B 站元数据接口（api.bilibili.com）会被 412 风控，直接走转发。
  const directFirst = kind === 'media' || isShort(safeURL(value, site, kind, sites[site].referer).href);
  if (!directFirst) return fetchUpstream(value, site, kind, signal, range, relay);
  try {
    return await fetchUpstream(value, site, kind, signal, range, null);
  } catch (error) {
    if (error?.blocked) return fetchUpstream(value, site, kind, signal, range, relay);
    throw error;
  }
}

export async function readText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let output = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) return output + decoder.decode();
    limit -= value.length;
    if (limit < 0) {
      await reader.cancel();
      throw new DownloadError('数据超出允许大小。',413);
    }
    output += decoder.decode(value,{stream:true});
  }
}

function isShort(url) {
  return /^https:\/\/(?:v\.douyin\.com|v\.kuaishou\.com|b23\.tv|bili2233\.cn)\//.test(url);
}

function parseState(html, marker) {
  const match = marker.exec(html);
  if (match) {
    const start = match.index + match[0].length;
    const end = html.indexOf('</script>', start);
    const chunk = html.slice(start, end < 0 ? undefined : end);
    try { return JSON.parse(chunk.slice(0, chunk.lastIndexOf('}') + 1)); } catch {}
  }
  if (/验证码|captcha|安全验证/i.test(html)) throw new DownloadError('平台要求验证，请在原平台查看。');
  throw new DownloadError(invalidData);
}

function findRecord(root, test, depth = 0) {
  if (depth > 12) return;
  if (typeof root === 'string' && root.startsWith('{') && root.includes('mainMvUrl')) {
    try { root = JSON.parse(root); } catch { return; }
  }
  if (!root || typeof root !== 'object') return;
  if (test(root)) return root;
  for (const child of Object.values(root)) {
    const record = findRecord(child, test, depth + 1);
    if (record) return record;
  }
}

async function douyin(id, quality, signal, env) {
  const page = await upstream(`https://www.iesdouyin.com/share/video/${id}/`, '抖音','pages',signal,undefined,env);
  const state = parseState(await readText(page, 4<<20), /window\._ROUTER_DATA\s*=\s*/);
  const item = findRecord(state, x => String(x.aweme_id) === id);
  if (!item || item.status?.is_delete || item.is_delete) throw new DownloadError(unavailable);
  if (item.status?.is_private || item.status?.is_friend_see || item.private_status ||
      item.video_control?.allow_download === false || item.status?.allow_download === false || item.video_control?.prevent_download_type > 0) throw new DownloadError(restricted);
  if (!item.video || item.images?.length || item.image_post_info) throw new DownloadError(unsupported);
  const addr = item.video.play_addr;
  if (!addr?.url_list?.[0]) throw new DownloadError(invalidData);
  const url = safeURL(addr.url_list[0], '抖音','media','https://www.iesdouyin.com/');
  let label = '分享页画质';
  if (url.hostname === 'aweme.snssdk.com' && url.searchParams.has('ratio')) {
    url.searchParams.set('ratio', quality === 'original' ? 'default' : quality);
    label = quality === 'original' ? '原画优先' : quality.toUpperCase() + ' 优先';
  }
  let fallbackUrl;
  // playwm 是带水印流；同参数的 play 为无水印流（桌面版 v1.3.0 的做法），失败时回退到原流。
  if (url.pathname.includes('playwm')) {
    fallbackUrl = url.href;
    url.pathname = url.pathname.replace('playwm', 'play');
  }
  return {id,title:item.desc, author:item.author?.nickname, quality:label, url:url.href, fallbackUrl};
}

async function kuaishou(id, signal, env) {
  const page = await upstream(`https://v.m.chenzhongtech.com/fw/photo/${id}`, '快手','pages',signal,undefined,env);
  const state = parseState(await readText(page, 4<<20), /window\.(?:INIT_STATE|__INITIAL_STATE__)\s*=\s*/);
  // 快手分享路径是短码，页面 photoId 则可能是内部数字编号。
  const photo = findRecord(state, x => !!(x.mainMvUrls || x.mainMvUrl) && (!x.photoId || x.photoId === id || /^\d+$/.test(x.photoId)));
  if (!photo) throw new DownloadError(invalidData);
  if (photo.photoType && photo.photoType !== 'VIDEO') throw new DownloadError(unsupported);
  if (photo.isPrivate || photo.allowDownload === false || photo.disableDownload) throw new DownloadError(restricted);
  const src = [photo.mainMvUrls ?? photo.mainMvUrl].flat().find(x=>typeof x === 'string' || x?.url);
  if (!src) throw new DownloadError(invalidData);
  const side = Math.min(photo.width,photo.height);
  const title = photo.caption || photo.title;
  return {id, title:title === '...' ? '快手视频' : title, author:photo.userName || photo.user?.name,
    quality:side > 0 ? `${side}P` : '分享页画质', url:src.url || src};
}

async function biliData(path, signal, env) {
  const response = await upstream('https://api.bilibili.com/x/' + path,'B站','pages',signal,undefined,env);
  let json;
  try { json = JSON.parse(await readText(response, 2<<20)); }
  catch { throw new DownloadError('B站没有返回可用数据，请稍后重试。',502); }
  if ([-352,-412,-509,-799].includes(json.code)) throw new DownloadError('B站限制了本次访问，请稍后再试。',502);
  if (json.code !== 0 || !json.data) throw new DownloadError(json.code === -404 ? unavailable : restricted);
  return json.data;
}

async function bilibili(id, p, quality, signal, env) {
  const arg = id.startsWith('av') ? `aid=${id.slice(2)}` : `bvid=${id}`;
  const video = await biliData(`web-interface/view?${arg}`,signal,env);
  if (video.rights?.download === 0 || video.rights?.pay || video.rights?.is_stein_gate || video.redirect_url) throw new DownloadError(restricted);
  const part = video.pages?.[p - 1];
  if (!part && p > 1) throw new DownloadError('未找到指定分 P，请检查链接。');
  const cid = Number(part?.cid || video.cid);
  if (!cid || !video.bvid) throw new DownloadError(invalidData);
  const qn = quality === '720p' ? 64 : quality === '1080p' ? 80 : 127;
  const play = await biliData(`player/playurl?bvid=${encodeURIComponent(video.bvid)}&cid=${cid}&qn=${qn}&fnval=0&fnver=0&fourk=0`, signal, env);
  if (play.is_preview || play.durl?.length !== 1 || play.format?.includes('flv')) throw new DownloadError('B站未提供公开的单文件 MP4，请在原平台查看。');
  const stream = play.durl[0];
  const urls = [stream.url,...(stream.backup_url || [])].filter(Boolean).filter(raw=>{
    try { safeURL(raw,'B站','media'); return true; } catch { return false; }
  });
  const url = urls.find(raw => /\.bilivideo\.(com|cn|net)$/.test(new URL(raw).hostname)) ?? urls[0];
  if (!url) throw new DownloadError(invalidData);
  const label = {6:'240P',16:'360P',32:'480P',64:'720P',74:'720P60',80:'1080P',112:'1080P+',116:'1080P60',120:'4K'}[play.quality];
  return {id:video.bvid, title:video.title + (p>1 ? ` P${p} ${part.part || ''}` : ''), author:video.owner?.name,
    quality:label || '公开画质', url, cid};
}

export async function resolve(ref, quality, signal, env) {
  if (isShort(ref.url)) {
    const expanded = await upstream(ref.url,ref.site,'pages',signal,undefined,env);
    if (!expanded.site) {
      await expanded.body?.cancel();
      throw new DownloadError('短链未指向公开视频，请使用完整作品链接。');
    }
    ref = expanded;
  }
  const url = new URL(ref.url);
  const id = url.pathname.split('/').pop();
  if (ref.site === '抖音') return douyin(id,quality,signal,env);
  if (ref.site === '快手') return kuaishou(id,signal,env);
  return bilibili(id, Number(url.searchParams.get('p') || 1),quality,signal,env);
}
